from contextlib import asynccontextmanager
from service_app.assessment_return import outstanding_attempt
from service_app.cancellation_decisions import requested as cancellation_requested
from service_app.sale_delivery_terms import required_terms_missing
from service_app.payment_clock import can_initiate, initiated_until, deadline_for
from uuid import UUID, uuid4
from fastapi import APIRouter, Depends, Header, Request
from bt_contracts.orders.payments import StartPayment, SelectPaymentMethod, Simulate, PaymentCallback
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.app.db import unit_of_work
from service_app.orders_dependencies import principal
from service_app.maintenance_assessment import verify_confirmation
from service_app.orders_kernel import command, lock_order, order_fact, decoded, audit
from .processor import project, verify, sign, secret, process, current_payment_result, recovery_operator
from bt_contracts.orders.payments.signatures import callback_bytes
from pathlib import Path
from bt_runtime.modules import Module

financial_readiness = Module(
    id='L13.journal', root=Path(__file__).resolve().parents[1] / 'journal',
    routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=(),
).load('movements.py:financial_readiness')


@asynccontextmanager
async def orders_lifespan(app):
    from service_app.bootstrap import configure_orders

    configure_orders(app)
    yield


router = APIRouter(tags=["simulated-payments-v1"], lifespan=orders_lifespan)


def owner(actor, order):
    if (
        actor.actor.organization_id is not None
        or actor.actor.subject_id != order["buyer_id"]
        or "buyer" not in actor.roles
    ):
        raise AccessDenied("Only the current individual buyer may pay")


@router.get("/v1/orders/{order_id}/checkout")
async def checkout(order_id: UUID, request: Request, actor=Depends(principal)):
    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, order_id)
        if order is None:
            raise PublicError("order_unknown", "Order not found.", status=404)
        owner(actor, order)
        if order["currency"] != "USD":
            raise PublicError("legacy_currency_reconciliation_required", "This archived order needs recorded reconciliation.", status=409)
        quote = await tx.fetchrow(
            "SELECT * FROM l13_order_quotes WHERE order_id=$1", order_id
        )
        attempts = await tx.fetch(
            "SELECT * FROM l13_payment_attempts WHERE order_id=$1 ORDER BY created_at DESC,id DESC LIMIT 20",
            order_id,
        )
        now = await tx.fetchval("SELECT clock_timestamp()")
        pricing_state = await tx.fetchval("SELECT state FROM l13_quote_commitments WHERE order_id=$1", order_id)
        readiness = await financial_readiness(tx, order_id)
        cancelled = await cancellation_requested(tx, order_id)
        terms_missing = await required_terms_missing(tx,order)
        return {
            "financial_readiness": readiness,
            "order": order_fact(order),
            "quote": decoded(quote["snapshot"]) if quote else None,
            "attempts": [project(a) for a in attempts],
            "simulated": True,
            "pricing_commit_state": pricing_state,
            "method_deadlines": {
                route: deadline_for(order.get("notified_at"), route, order.get("initiation_extended_until"))
                for route in ("card", "whish", "omt")
            },
            "payable": not terms_missing and cancelled is None and readiness["movement_status"] == "none" and quote is not None
            and pricing_state != "reconciliation"
            and (
                order["state"] == "awaiting_payment"
                or (
                    order["state"] == "payment_unknown"
                    and bool(attempts)
                    and attempts[0]["state"] == "declined"
                )
            )
            and order["currency"] == "USD"
            and order.get("deadline") is not None
            and now < order["deadline"]
            and not any(
                attempt["state"] in {"pending", "confirmed", "held"}
                for attempt in attempts
            ),
            "server_time": now.isoformat(),
            "requires_current_quote": quote is None,
        }


async def maintenance_payment_guard(tx, order, request):
    try:
        await verify_confirmation(tx, order, getattr(request.app.state, 'intake_authority', None),
                                  require_checkout_approval=True)
    except PermissionError:
        raise PublicError('assessment_confirmation_required', 'The physical watch must be confirmed first.', status=409) from None
    except (ConnectionError, TimeoutError):
        raise PublicError('assessment_confirmation_unavailable', 'Current watch confirmation cannot be verified.', status=503) from None


@router.post("/v1/orders/{order_id}/payment-method")
async def select_method(
    order_id: UUID, body: SelectPaymentMethod, request: Request,
    actor=Depends(principal), idempotency_key: str = Header(default=""),
):
    async def apply(tx):
        order = await lock_order(tx, order_id)
        owner(actor, order)
        if await tx.fetchval("SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1", order_id):
            return {"status": "pending", "code": "reconciliation_required"}
        if order["revision"] != body.expected_revision:
            return {"status": "denied", "code": "stale_revision"}
        if await tx.fetchval("SELECT state FROM l13_quote_commitments WHERE order_id=$1", order_id) == "reconciliation":
            return {"status": "denied", "code": "quote_reconciliation_required"}
        if (order["state"] not in {"awaiting_payment", "payment_unknown"} or not order["notified_at"]
                or await cancellation_requested(tx, order_id)):
            return {"status": "denied", "code": "order_not_payable"}
        now = await tx.fetchval("SELECT clock_timestamp()")
        if order["deadline"] is None or now >= order["deadline"]:
            return {"status": "denied", "code": "deadline_elapsed"}
        if await tx.fetchval("SELECT 1 FROM l13_payment_attempts WHERE order_id=$1 AND state<>'declined'", order_id):
            return {"status": "denied", "code": "reconciliation_required"}
        if await required_terms_missing(tx,order):
            return {"status":"denied","code":"delivery_terms_required"}
        await maintenance_payment_guard(tx, order, request)
        # Selection can shorten the remaining window, never move its start time.
        order = await tx.fetchrow(
            "UPDATE l08_orders SET payment_method=$2,deadline=$3,revision=revision+1 WHERE id=$1 RETURNING *",
            order_id, body.route, deadline_for(order["notified_at"], body.route, order["initiation_extended_until"]),
        )
        return {"status": "succeeded", "order": order_fact(order)}
    return await command(request.app.state.pool, "user:" + str(actor.actor.subject_id), idempotency_key,
                         "payment-method", {"order_id": order_id, **body.model_dump()}, apply, request_id=request.state.request_id)


@router.post("/v1/orders/{order_id}/payment-attempts")
async def start(
    order_id: UUID,
    body: StartPayment,
    request: Request,
    actor=Depends(principal),
    idempotency_key: str = Header(default=""),
):
    secret()  # Missing configuration must fail closed before producing any attempt.
    current = await request.app.state.pool.fetchrow(
        "SELECT * FROM l08_orders WHERE id=$1", order_id
    )
    if current is None:
        raise PublicError("order_unknown", "Order not found.", status=404)
    owner(actor, current)

    async def apply(tx):
        order = await lock_order(tx, order_id)
        owner(actor, order)
        if await tx.fetchval("SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1", order_id):
            return {"status": "pending", "code": "reconciliation_required"}
        existing = await tx.fetchrow(
            "SELECT * FROM l13_payment_attempts WHERE order_id=$1 AND state IN ('pending','confirmed','held')",
            order_id,
        )
        if existing:
            return {
                "status": "succeeded",
                "attempt": project(existing),
                "paid": order["state"] == "paid_held",
            }
        if order["revision"] != body.expected_revision:
            return {"status": "denied", "code": "stale_revision"}
        if await tx.fetchval("SELECT state FROM l13_quote_commitments WHERE order_id=$1", order_id) == "reconciliation":
            return {"status": "denied", "code": "quote_reconciliation_required"}
        outstanding = await outstanding_attempt(tx, order, body.route)
        if not outstanding and (order["state"] not in {"awaiting_payment", "payment_unknown"}
                                or await cancellation_requested(tx, order_id)):
            return {"status": "denied", "code": "order_not_payable"}
        latest = await tx.fetchrow(
            "SELECT state FROM l13_payment_attempts WHERE order_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",
            order_id,
        )
        if not outstanding and order["state"] == "payment_unknown" and (
            not latest or latest["state"] != "declined"
        ):
            return {"status": "denied", "code": "reconciliation_required"}
        quote = await tx.fetchrow(
            "SELECT * FROM l13_order_quotes WHERE order_id=$1", order_id
        )
        if quote is None:
            return {"status": "denied", "code": "retained_quote_required"}
        provided = any(
            value is not None
            for value in (body.quote_revision, body.total_minor, body.currency)
        )
        matches = (
            body.quote_revision == quote["quote_revision"]
            and body.total_minor == order["total_minor"]
            and body.currency == order["currency"]
        )
        if (provided and not matches) or (
            not provided and not decoded(quote["snapshot"]).get("reviewed_at")
        ):
            return {"status": "denied", "code": "exact_quote_review_required"}
        now = await tx.fetchval("SELECT clock_timestamp()")
        if not outstanding and not can_initiate(order, body.route, now):
            return {"status": "denied", "code": "deadline_elapsed"}
        extension = initiated_until(order, body.route, now) if not outstanding else None
        if not outstanding:
            if await required_terms_missing(tx,order):
                return {"status":"denied","code":"delivery_terms_required"}
            await maintenance_payment_guard(tx, order, request)
        await recovery_operator(tx, order)
        attempt_id = uuid4()
        attempt = await tx.fetchrow(
            """INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,route,reference)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *""",
            attempt_id,
            order_id,
            order["buyer_id"],
            order["quote_id"],
            quote["quote_revision"],
            order["currency"],
            order["total_minor"],
            body.route,
            "SIM-" + str(attempt_id),
        )
        if outstanding:
            await tx.execute('''UPDATE l08_orders SET state='payment_unknown',revision=revision+1,payment_method=$2
                WHERE id=$1''', order_id, body.route)
        else:
            await tx.execute(
                """UPDATE l08_orders SET state='payment_unknown',revision=revision+1,payment_method=$2,
                initiation_extended_until=$3,deadline=$4 WHERE id=$1""",
                order_id, body.route, extension, deadline_for(order["notified_at"], body.route, extension),
            )
        from service_app.auction_support_events import record as record_auction_support

        await record_auction_support(tx, order)
        await audit(
            tx,
            order_id,
            "user:" + str(actor.actor.subject_id),
            "payment-attempt",
            "Simulated " + body.route + " attempt retained",
            order["revision"] + 1,
        )
        return {"status": "succeeded", "attempt": project(attempt), "paid": False}

    value = await command(
        request.app.state.pool,
        "user:" + str(actor.actor.subject_id),
        idempotency_key,
        "payment-start",
        {"order_id": order_id, **body.model_dump(exclude_none=True)},
        apply,
        request_id=request.state.request_id,
    )

    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, order_id)
        owner(actor, order)
        return await current_payment_result(tx, order_id, value)


async def process_callback(tx, body, request):
    source = getattr(request.app.state, 'intake_authority', None)
    if source is None:
        return await process(tx, body, request.state.request_id)
    return await process(tx, body, request.state.request_id, assessment_source=source)


@router.post("/callbacks/v1/simulated")
async def callback(request: Request, x_bt_signature: str = Header(default="")):
    raw = await callback_bytes(request)
    body = verify(raw, x_bt_signature)
    async with unit_of_work(request.app.state.pool) as tx:
        return await process_callback(tx, body, request)


@router.post("/v1/payment-attempts/{attempt_id}/simulate")
async def simulate(
    attempt_id: UUID,
    body: Simulate,
    request: Request,
    actor=Depends(principal),
    idempotency_key: str = Header(default=""),
):
    current = await request.app.state.pool.fetchrow(
        """SELECT o.* FROM l08_orders o JOIN l13_payment_attempts a ON a.order_id=o.id WHERE a.id=$1""",
        attempt_id,
    )
    if current is None:
        raise PublicError("attempt_unknown", "Payment attempt not found.", status=404)
    owner(actor, current)

    async def apply(tx):
        # Same lock order as callback/start. No separate simulator success algorithm.
        order = await lock_order(tx, current["id"])
        owner(actor, order)
        attempt = await tx.fetchrow(
            "SELECT * FROM l13_payment_attempts WHERE id=$1", attempt_id
        )
        callback = PaymentCallback(
            event_id=uuid4(),
            attempt_id=attempt_id,
            **{
                k: attempt[k]
                for k in (
                    "order_id",
                    "buyer_id",
                    "quote_id",
                    "quote_revision",
                    "currency",
                    "total_minor",
                    "route",
                    "reference",
                )
            },
            outcome=body.outcome,
            sequence=attempt["sequence"] + 1,
        )
        raw = callback.model_dump_json().encode()
        signature = sign(raw)
        verified = verify(raw, signature)
        result = await process_callback(tx, verified, request)
        if getattr(request.app.state, 'native_callback_capture_enabled', False):
            await tx.execute(
                'INSERT INTO l13_simulator_callback_captures(event_id,attempt_id,payload,signature) VALUES($1,$2,$3,$4)',
                callback.event_id, attempt_id, raw, signature,
            )
        return result

    value = await command(
        request.app.state.pool,
        "user:" + str(actor.actor.subject_id),
        idempotency_key,
        "simulate",
        {"attempt_id": attempt_id, **body.model_dump()},
        apply,
        request_id=request.state.request_id,
    )

    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, current['id'])
        owner(actor, order)
        return await current_payment_result(tx, current['id'], value)


def require_capture(request):
    from service_app.orders_dependencies import service

    if not getattr(request.app.state, 'native_callback_capture_enabled', False):
        raise PublicError('capture_unavailable', 'Callback capture is unavailable.', status=404)
    service(request, 'orders')


def capture_response(attempt_id, row):
    from base64 import b64encode
    from fastapi.responses import JSONResponse

    if row is None:
        raise PublicError('capture_unknown', 'The original simulator event is required.', status=404)
    return JSONResponse({'schema_version': 1, 'simulated': True, 'attempt_id': str(attempt_id),
                         'event_id': str(row['event_id']), 'body_base64': b64encode(row['payload']).decode('ascii'),
                         'signature': row['signature']}, headers={'Cache-Control': 'no-store'})


@router.get('/internal/v1/payment-attempts/{attempt_id}/simulator-callbacks/confirmed')
async def captured_confirmation(attempt_id: UUID, request: Request):
    require_capture(request)
    # Select the event that actually posted payment, not the most recent result.
    row = await request.app.state.pool.fetchrow(
        '''SELECT c.event_id,c.payload,c.signature FROM l13_journal_groups g
           JOIN l13_payment_origins o ON o.posting_id=g.id
           JOIN l13_simulator_callback_captures c
             ON c.event_id=o.confirmation_event_id AND c.attempt_id=g.attempt_id
           WHERE g.attempt_id=$1''',
        attempt_id,
    )
    return capture_response(attempt_id, row)


@router.get('/internal/v1/payment-attempts/{attempt_id}/simulator-callbacks/{event_id}')
async def captured_callback(attempt_id: UUID, event_id: UUID, request: Request):
    require_capture(request)
    row = await request.app.state.pool.fetchrow(
        'SELECT event_id,payload,signature FROM l13_simulator_callback_captures WHERE attempt_id=$1 AND event_id=$2',
        attempt_id, event_id,
    )
    return capture_response(attempt_id, row)


@router.get('/internal/v1/payment-attempts/{attempt_id}/simulator-callbacks')
async def captured_callback_ids(attempt_id: UUID, request: Request):
    from fastapi.responses import JSONResponse

    require_capture(request)
    rows = await request.app.state.pool.fetch(
        'SELECT event_id FROM l13_simulator_callback_captures WHERE attempt_id=$1 ORDER BY created_at DESC,event_id DESC LIMIT 20',
        attempt_id,
    )
    return JSONResponse({'schema_version': 1, 'simulated': True, 'event_ids': [str(row['event_id']) for row in rows]},
                        headers={'Cache-Control': 'no-store'})
