import json
from datetime import datetime, timezone
from uuid import UUID, uuid4
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Query
from bt_contracts.orders.allocation import RegisterWatch, ReserveWatch, FenceWatch, CustodyFact, Transition
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import require_scope
from bt_runtime.app.db import unit_of_work
from .dependencies import principal, service, quote, organization_principal, require_order_read
from .repository import command, audit, event, denied, order_view, watch_view
from .communications import reservation_notice, payment_notice

router = APIRouter(tags=["allocation-v1"])


def user_key(actor):
    return "user:" + str(actor.actor.subject_id)


def scoped(actor, row, permission):
    require_scope(actor, permission, row["organization_id"])


def readable(actor, row):
    if actor.actor.organization_id is None and (
        actor.actor.subject_id == row["buyer_id"]
        or (row["organization_id"] is None and actor.actor.subject_id == row["seller_id"])
    ):
        return
    require_order_read(actor, row["organization_id"])


@router.post("/internal/v1/watches/register")
async def register(body: RegisterWatch, request: Request, idempotency_key: str = Header(default="")):
    service(request, "catalog")

    async def apply(tx):
        # The physical id lock serializes new registrations as well as existing rows.
        await tx.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", "l08-watch:" + str(body.watch_id))
        await tx.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", "l08-listing:" + str(body.listing_id))
        existing = await tx.fetchrow("SELECT * FROM l08_watches WHERE id=$1 FOR UPDATE", body.watch_id)
        if existing:
            # A relisted watch: its seller withdrew it, and the same listing publishes it again at a later
            # revision. Nothing else about the watch may differ, and no other held state is reopened.
            if (
                existing["status"] == "withdrawn"
                and existing["source_kind"] == "withdraw"
                and body.listing_revision > existing["listing_revision"]
                and all(
                    existing[k] == v
                    for k, v in body.model_dump().items()
                    if k not in ("watch_id", "listing_revision")
                )
            ):
                row = await tx.fetchrow(
                    """UPDATE l08_watches SET status='available',source_id=NULL,source_kind=NULL,
                    listing_revision=$2,revision=revision+1 WHERE id=$1 RETURNING *""",
                    body.watch_id,
                    body.listing_revision,
                )
                await audit(tx, body.watch_id, "service:catalog", "relist", "Listing published again", row["revision"])
                await event(tx, request, "watch-registered", body.watch_id, row["revision"])
                return {"status": "succeeded", "resource_id": str(body.watch_id), "watch": watch_view(row)}
            if any(existing[k] != v for k, v in body.model_dump().items() if k != "watch_id"):
                return denied("watch_already_registered")
            return {"status": "succeeded", "resource_id": str(body.watch_id), "watch": watch_view(existing)}
        if await tx.fetchval("SELECT 1 FROM l08_watches WHERE listing_id=$1", body.listing_id):
            return denied("listing_already_registered")
        row = await tx.fetchrow(
            """INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode,is_demo)
            VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *""",
            body.watch_id,
            body.listing_id,
            body.seller_id,
            body.organization_id,
            body.listing_revision,
            body.sale_mode,
            body.is_demo,
        )
        await audit(tx, body.watch_id, "service:catalog", "register", "Listing publication", 1)
        await event(tx, request, "watch-registered", body.watch_id, 1)
        return {"status": "succeeded", "resource_id": str(body.watch_id), "watch": watch_view(row)}

    return await command(
        request.app.state.pool,
        "service:catalog",
        idempotency_key,
        "register",
        body.model_dump(),
        apply,
        request_id=request.state.request_id,
    )


# A customer's own watch under a care job is private. Only watches offered for sale are answered here.
PUBLIC_WATCH = """SELECT * FROM l08_watches w WHERE {}=$1 AND NOT EXISTS(
    SELECT 1 FROM l08_orders o WHERE o.watch_id=w.id AND o.order_kind='service_job')"""


@router.get("/v1/watches/{watch_id}/availability")
async def availability(watch_id: UUID, request: Request):
    row = await request.app.state.pool.fetchrow(PUBLIC_WATCH.format("w.id"), watch_id)
    if not row:
        raise HTTPException(404)
    return watch_view(row)


@router.get("/v1/listings/{listing_id}/availability")
async def listing_availability(listing_id: UUID, request: Request):
    row = await request.app.state.pool.fetchrow(PUBLIC_WATCH.format("w.listing_id"), listing_id)
    if not row:
        raise HTTPException(404)
    return watch_view(row)


@router.get("/v1/listings/{listing_id}/sale")
async def listing_sale(listing_id: UUID, request: Request):
    """Whether the listing's watch has been sold. No party, price or order reference is shown."""
    sold = await request.app.state.pool.fetchval(
        "SELECT EXISTS(SELECT 1 FROM l08_orders o WHERE o.watch_id=w.id AND o.state='paid_held') "
        "FROM l08_watches w WHERE w.listing_id=$1", listing_id)
    if sold is None:
        raise HTTPException(404)
    return {"listing_id": str(listing_id), "sold": sold}


@router.get("/internal/v1/watches/{watch_id}/fence")
async def fence_read(watch_id: UUID, source_id: UUID, request: Request):
    service(request, {"catalog", "auction"})
    row = await request.app.state.pool.fetchrow("SELECT * FROM l08_watches WHERE id=$1", watch_id)
    if not row:
        raise HTTPException(404)
    return {**watch_view(row), "source_matches": row["source_id"] == source_id}


@router.get("/internal/v1/operations/{operation_id}")
async def service_operation(operation_id: UUID, request: Request):
    caller = service(request, {"catalog", "auction"})
    value = await request.app.state.pool.fetchval(
        "SELECT result FROM l08_operations WHERE id=$1 AND actor_key=$2", operation_id, "service:" + caller
    )
    if value is None:
        raise HTTPException(404)
    return json.loads(value)


@router.post("/v1/reservations")
async def reserve(
    body: ReserveWatch, request: Request, actor=Depends(principal), idempotency_key: str = Header(default="")
):
    if "buyer" not in actor.roles or actor.actor.organization_id is not None:
        raise AccessDenied("Individual buyer permission required")
    actor_key = user_key(actor)
    # Known outcomes reconcile before bounded preflight; no remote call holds a watch lock.
    known = await request.app.state.pool.fetchval(
        "SELECT 1 FROM l08_operations WHERE actor_key=$1 AND idempotency_key=$2", actor_key, idempotency_key
    )
    validated = None if known else await quote(request, body.quote_id)

    async def apply(tx):
        row = await tx.fetchrow("SELECT * FROM l08_watches WHERE id=$1 FOR UPDATE", body.watch_id)
        if not row:
            return denied("watch_unknown")
        if row["seller_id"] == actor.actor.subject_id or row["organization_id"] in actor.organizations:
            return denied("self_purchase")
        if row["status"] != "available":
            return denied("watch_unavailable")
        if row["revision"] != body.expected_revision:
            return denied("stale_revision")
        if row["sale_mode"] != "fixed":
            return denied("sale_mode_unavailable")
        now = await tx.fetchval("SELECT clock_timestamp()")
        if (
            validated.quote_id != body.quote_id
            or validated.buyer_id != actor.actor.subject_id
            or validated.listing_id != row["listing_id"]
            or validated.listing_revision != row["listing_revision"]
        ):
            return denied("quote_mismatch")
        # Refuse expiry on either server clock: a slightly lagging database
        # host must not extend a Pricing UTC deadline already elapsed here.
        if max(now, datetime.now(timezone.utc)) >= validated.expires_at:
            return denied("quote_expired")
        if validated.currency != "USD":
            return denied("legacy_currency_reconciliation_required")
        deadline = None
        order_id = uuid4()
        order = await tx.fetchrow(
            """INSERT INTO l08_orders(id,watch_id,buyer_id,seller_id,organization_id,quote_id,
            state,currency,total_minor,deadline,listing_id,is_demo) VALUES($1,$2,$3,$4,$5,$6,'awaiting_notification',$7,$8,$9,$10,$11) RETURNING *""",
            order_id,
            body.watch_id,
            actor.actor.subject_id,
            row["seller_id"],
            row["organization_id"],
            body.quote_id,
            validated.currency,
            validated.total_minor,
            deadline,
            row["listing_id"],
            row["is_demo"],
        )
        await tx.execute(
            "UPDATE l08_watches SET status='reserved',source_id=$2,revision=revision+1 WHERE id=$1",
            body.watch_id,
            order_id,
        )
        await audit(tx, order_id, actor_key, "reserve", "Fixed-price reservation", 1)
        await audit(tx, body.watch_id, actor_key, "reserve", "Exclusive physical commitment", row["revision"] + 1)
        await event(tx, request, "reserved", order_id, 1)
        await reservation_notice(tx, request, order)
        await payment_notice(tx, request, order)
        return {"status": "succeeded", "resource_id": str(order_id), "order": order_view(order)}

    return await command(
        request.app.state.pool,
        actor_key,
        idempotency_key,
        "reserve",
        body.model_dump(),
        apply,
        request_id=request.state.request_id,
    )


@router.post("/internal/v1/watches/{watch_id}/fences")
async def fence(watch_id: UUID, body: FenceWatch, request: Request, idempotency_key: str = Header(default="")):
    service(request, "auction")

    async def apply(tx):
        row = await tx.fetchrow("SELECT * FROM l08_watches WHERE id=$1 FOR UPDATE", watch_id)
        if not row:
            return denied("watch_unknown")
        if row["sale_mode"] != "auction":
            return denied("sale_mode_unavailable")
        if row["status"] == "fenced" and row["source_id"] == body.source_id:
            return {"status": "succeeded", "resource_id": str(watch_id), "watch": watch_view(row)}
        if row["status"] != "available":
            return denied("watch_unavailable")
        if row["revision"] != body.expected_revision:
            return denied("stale_revision")
        row = await tx.fetchrow(
            "UPDATE l08_watches SET status='fenced',source_id=$2,revision=revision+1 WHERE id=$1 RETURNING *",
            watch_id,
            body.source_id,
        )
        await audit(tx, watch_id, "service:auction", "fence", body.reason, row["revision"])
        await event(tx, request, "fenced", watch_id, row["revision"])
        return {"status": "succeeded", "resource_id": str(watch_id), "watch": watch_view(row)}

    return await command(
        request.app.state.pool,
        "service:auction",
        idempotency_key,
        "fence",
        {"watch_id": watch_id, **body.model_dump()},
        apply,
        request_id=request.state.request_id,
    )


@router.get("/v1/operations/{operation_id}")
async def operation(operation_id: UUID, request: Request, actor=Depends(principal)):
    value = await request.app.state.pool.fetchval(
        "SELECT result FROM l08_operations WHERE id=$1 AND actor_key=$2", operation_id, user_key(actor)
    )
    if value is None:
        raise HTTPException(404)
    return json.loads(value)


@router.get("/v1/me/reservations")
async def buyer_reservations(
    request: Request,
    limit: int = Query(default=100, ge=1, le=100),
    cursor: UUID | None = None,
    actor=Depends(principal),
):
    if "buyer" not in actor.roles:
        raise AccessDenied("Buyer permission required")
    if cursor is not None and not await request.app.state.pool.fetchval(
        "SELECT 1 FROM l08_orders WHERE id=$1 AND buyer_id=$2", cursor, actor.actor.subject_id
    ):
        raise PublicError("invalid_cursor", "Reload the first reservations page.", status=422)
    rows = await request.app.state.pool.fetch(
        """SELECT * FROM l08_orders o WHERE buyer_id=$1 AND currency='USD' AND (state='awaiting_notification' OR (state IN ('awaiting_payment','payment_unknown') AND deadline>clock_timestamp()))
        AND ($2::uuid IS NULL OR (o.created_at,o.id)<(SELECT created_at,id FROM l08_orders WHERE id=$2 AND buyer_id=$1))
        ORDER BY created_at DESC,id DESC LIMIT $3""",
        actor.actor.subject_id,
        cursor,
        limit + 1,
    )
    items = [
        {
            "reservation_id": str(row["id"]),
            "listing_id": str(row["listing_id"]),
            "buyer_id": str(row["buyer_id"]),
            "state": row["state"],
            "total_minor": row["total_minor"],
            "currency": row["currency"],
            "revision": row["revision"],
            "expires_at": row["deadline"].isoformat() if row["deadline"] else None,
            "is_demo": row["is_demo"],
            # A care job carries a stand-in listing that is never in the catalog, so its kind travels with it.
            "order_kind": row["order_kind"],
        }
        for row in rows[:limit]
    ]
    return {"items": items, "next_cursor": str(rows[limit - 1]["id"]) if len(rows) > limit else None}


async def with_holds(pool, views):
    """Each job's latest hold kind and time, so a buyer's job card can say why work stopped; null when not held."""
    ids = [UUID(view["id"]) for view in views if view.get("order_kind") in ("service_job", "customization_job")]
    latest = {}
    if ids:
        for row in await pool.fetch(
            """SELECT DISTINCT ON (order_id) order_id,kind,created_at FROM l19_order_work_holds
            WHERE order_id=ANY($1::uuid[]) ORDER BY order_id,hold_revision DESC""", ids,
        ):
            latest[str(row["order_id"])] = row
    return [
        view | {"hold_kind": latest[view["id"]]["kind"] if view["id"] in latest else None,
                "held_since": latest[view["id"]]["created_at"].isoformat() if view["id"] in latest else None}
        if view.get("order_kind") in ("service_job", "customization_job") else view
        for view in views
    ]


@router.get("/v1/orders")
async def orders(request: Request, actor=Depends(principal)):
    # Current selected organization is verified, never inferred from an old seller id.
    selected = actor.actor.organization_id
    if selected is not None:
        require_order_read(actor, selected)
    # A reader that wants one kind asks for it, so the newest 100 are not filled by the others.
    rows = await request.app.state.pool.fetch(
        """SELECT * FROM l08_orders WHERE currency='USD' AND (
        ($2::uuid IS NULL AND (buyer_id=$1 OR (seller_id=$1 AND organization_id IS NULL)))
        OR ($2::uuid IS NOT NULL AND organization_id=$2))
        AND ($3::text IS NULL OR order_kind=$3)
        ORDER BY created_at DESC,id LIMIT 100""",
        actor.actor.subject_id,
        selected,
        request.query_params.get("order_kind"),
    )
    return {"items": await with_holds(request.app.state.pool, [order_view(row) for row in rows])}


@router.get("/v1/orders/{order_id}")
async def order(order_id: UUID, request: Request, actor=Depends(principal)):
    row = await request.app.state.pool.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
    if not row:
        raise HTTPException(404)
    readable(actor, row)
    if row["currency"] != "USD":
        raise PublicError("legacy_currency_reconciliation_required", "This archived order needs recorded reconciliation.", status=409)
    records = await request.app.state.pool.fetch(
        "SELECT action,reason,revision,occurred_at FROM l08_audit WHERE resource_id=$1 AND action IN ('reserve','allocate','allocate-job','payment-attempt','payment-confirmed','payment-notified','payment-hold','expiry-fence','expiry-release','pre-release-intake') ORDER BY id",
        order_id,
    )
    [view] = await with_holds(request.app.state.pool, [order_view(row)])
    return {"order": view, "history": [dict(r) for r in records]}


@router.post("/v1/orders/{order_id}/transitions")
async def transition(
    order_id: UUID,
    body: Transition,
    request: Request,
    actor=Depends(principal),
    idempotency_key: str = Header(default=""),
):
    current = await request.app.state.pool.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
    if not current:
        raise HTTPException(404)
    scoped(actor, current, "orders.manage")

    async def apply(tx):
        row = await tx.fetchrow("SELECT * FROM l08_orders WHERE id=$1 FOR UPDATE", order_id)
        if not row:
            raise HTTPException(404)
        scoped(actor, row, "orders.manage")
        if row["revision"] != body.expected_revision:
            return denied("stale_revision")
        if body.state != "payment_unknown" or row["state"] != "awaiting_payment":
            return denied("transition_unreleased")
        row = await tx.fetchrow(
            "UPDATE l08_orders SET state='payment_unknown',revision=revision+1 WHERE id=$1 RETURNING *", order_id
        )
        await audit(tx, order_id, user_key(actor), "payment-hold", body.reason, row["revision"])
        await event(tx, request, "state-changed", order_id, row["revision"])
        return {"status": "succeeded", "resource_id": str(order_id), "order": order_view(row)}

    return await command(
        request.app.state.pool,
        user_key(actor),
        idempotency_key,
        "transition",
        {"order_id": order_id, **body.model_dump()},
        apply,
        request_id=request.state.request_id,
    )


@router.post("/v1/orders/{order_id}/intake")
async def intake(
    order_id: UUID,
    body: CustodyFact,
    request: Request,
    actor=Depends(principal),
    idempotency_key: str = Header(default=""),
):
    current = await request.app.state.pool.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
    if not current:
        raise HTTPException(404)
    scoped(actor, current, "orders.intake")

    async def apply(tx):
        row = await tx.fetchrow("SELECT * FROM l08_orders WHERE id=$1 FOR UPDATE", order_id)
        if not row:
            raise HTTPException(404)
        scoped(actor, row, "orders.intake")
        if row["revision"] != body.expected_revision:
            return denied("stale_revision")
        now = await tx.fetchval("SELECT clock_timestamp()")
        if body.occurred_at > now or any(not a.strip() or len(a) > 200 for a in body.accessories):
            return denied("invalid_intake")
        revision = row["revision"] + 1
        fact_id = uuid4()
        await tx.execute(
            """INSERT INTO l08_intake(id,order_id,actor_id,actual_watch,accessories,location,condition,occurred_at,revision)
            VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)""",
            fact_id,
            order_id,
            actor.actor.subject_id,
            body.actual_watch,
            json.dumps(body.accessories),
            body.location,
            body.condition,
            body.occurred_at,
            revision,
        )
        await tx.execute("UPDATE l08_orders SET revision=$2 WHERE id=$1", order_id, revision)
        await audit(tx, order_id, user_key(actor), "pre-release-intake", body.reason, revision)
        await event(tx, request, "intake-recorded", order_id, revision)
        return {"status": "succeeded", "resource_id": str(fact_id), "revision": revision, "final_handover": False}

    return await command(
        request.app.state.pool,
        user_key(actor),
        idempotency_key,
        "intake",
        {"order_id": order_id, **body.model_dump()},
        apply,
        request_id=request.state.request_id,
    )


@router.get("/v1/custody/receipts/{receipt_id}")
async def custody_receipt(receipt_id: UUID, request: Request, actor=Depends(principal)):
    fact = await request.app.state.pool.fetchrow(
        """SELECT i.*,o.organization_id,o.order_kind FROM l08_intake i
        JOIN l08_orders o ON o.id=i.order_id WHERE i.id=$1""",
        receipt_id,
    )
    if not fact:
        raise HTTPException(404)
    if fact["organization_id"] is None:
        raise PublicError(
            "custody_not_business_scoped", "This fact is not an official-business custody receipt.", status=409
        )
    selected = await organization_principal(request, fact["organization_id"])
    if selected.actor.subject_id != actor.actor.subject_id:
        raise AccessDenied("Identity scope changed")
    allowed = False
    permissions = ("orders.intake", "intake.read", "intake.write", "business.records.read")
    if fact["order_kind"] in ("service_job", "customization_job"):
        # A member who works jobs records the arrival, so the same member can name its receipt on an intake.
        permissions += ("business.jobs.write",)
    for permission in permissions:
        try:
            require_scope(selected, permission, fact["organization_id"])
            allowed = True
            break
        except AccessDenied:
            pass
    if not allowed:
        raise AccessDenied("Current custody scope denied")
    async with unit_of_work(request.app.state.pool) as tx:
        await tx.fetchrow("SELECT id FROM l08_orders WHERE id=$1 FOR SHARE", fact["order_id"])
        latest = await tx.fetchval(
            "SELECT id FROM l08_intake WHERE order_id=$1 ORDER BY revision DESC LIMIT 1", fact["order_id"]
        )
        if latest != receipt_id:
            raise PublicError("custody_receipt_stale", "A newer custody fact exists.", status=409)
        await audit(
            tx,
            fact["order_id"],
            user_key(selected),
            "custody-proof-read",
            "Scoped technical-intake receipt verification",
            fact["revision"],
        )
        return {
            "id": str(receipt_id),
            "order_id": str(fact["order_id"]),
            "organization_id": str(fact["organization_id"]),
            "received_at": fact["occurred_at"].isoformat(),
            "revision": fact["revision"],
            "valid": True,
        }


@router.get("/v1/orders/{order_id}/intake")
async def intake_read(order_id: UUID, request: Request, actor=Depends(principal)):
    row = await request.app.state.pool.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
    if not row:
        raise HTTPException(404)
    scoped(actor, row, "orders.intake")
    rows = await request.app.state.pool.fetch(
        "SELECT * FROM l08_intake WHERE order_id=$1 ORDER BY recorded_at,id LIMIT 100", order_id
    )
    return {"items": [{**dict(r), "accessories": json.loads(r["accessories"])} for r in rows]}
