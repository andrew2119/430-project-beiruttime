from contextlib import asynccontextmanager
from datetime import datetime, timezone
from inspect import getmodule
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID

import asyncpg
import pytest
from pydantic import ValidationError
from bt_contracts_core.errors import PublicError
from httpx import ASGITransport, AsyncClient


def identifier(number):
    return UUID(int=number)


def financial(contract, **changes):
    data = dict(operation_key="refund:one", actor_id=identifier(1), organization_id=identifier(2),
                order_id=identifier(3), watch_id=identifier(4), expected_revision=1,
                source_id=identifier(5), source_revision=1, quote_id=identifier(6), quote_revision=1,
                policy_revision=1, kind="refund", recipient_id=identifier(7), amount_minor=500000,
                receipt_id=identifier(8), receipt_revision=1, dispute_revision=1, incident_revision=1)
    return contract.FinancialCommand(**(data | changes))


@pytest.fixture
def modules(lane_modules):
    contract = lane_modules("bt_contracts.orders.allocation.guarded_v3", "packages/contracts-orders/allocation/guarded_v3.py")
    module = lane_modules("guarded_money", "services/orders/modules/allocation/commitment/guarded.py")
    return contract, module


@pytest.mark.parametrize("change", [{"amount_minor": True}, {"amount_minor": 0}, {"currency": "LBP"},
    {"source_revision": 0}, {"expected_revision": True}, {"policy_revision": 0}])
def test_strict_binding(modules, change):
    with pytest.raises(ValidationError):
        financial(modules[0], **change)


@pytest.fixture
def execution(modules, monkeypatch):
    contract, module = modules
    binding = financial(contract)
    order = dict(id=binding.order_id, watch_id=binding.watch_id, quote_id=binding.quote_id,
                 organization_id=binding.organization_id, currency="USD", revision=1,
                 buyer_id=binding.recipient_id, seller_id=identifier(9))
    decision = contract.CurrentDecision(binding=binding, state="authorized", revision=1,
        next_actor=identifier(10), next_review_at=datetime(2026, 11, 18, tzinfo=timezone.utc), reason="Current decision")
    authority = SimpleNamespace(decision=AsyncMock(return_value=decision))
    outcome = contract.GuardedResult(operation_key=binding.operation_key, status="succeeded", revision=2,
        code="reserved", message_en="Refund amount reserved.", message_ar="تم حجز مبلغ الاسترداد.",
        next_actor=decision.next_actor, next_review_at=decision.next_review_at)
    boundary = SimpleNamespace(apply=AsyncMock(return_value=outcome))
    tx = SimpleNamespace(fetchval=AsyncMock())
    monkeypatch.setattr(module, "lock_order", AsyncMock(return_value=order))
    monkeypatch.setattr(module, "paid_fact", AsyncMock(return_value=dict(paid=True, quote_revision=1,
        retained_economics=dict(refundable_max_minor=500000, seller_net_minor=475000))))

    async def command(pool, actor, key, action, payload, handler, **kwargs):
        response = await handler(tx)
        await kwargs["retain_result"](tx, response)
        return response

    monkeypatch.setattr(module, "command", command)
    kwargs = dict(request_id="synthetic", authority=authority, boundary=boundary, responsible_actor=identifier(10))
    return contract, module, binding, order, authority, boundary, kwargs, tx


@pytest.mark.asyncio
async def test_exact_full_principal_reserved_through_one_boundary(execution):
    _, module, binding, _, authority, boundary, kwargs, tx = execution
    response = await module.refund(None, binding, **kwargs)
    assert response["status"] == "succeeded"
    boundary.apply.assert_awaited_once_with(tx, binding, authority.decision.return_value)
    assert authority.decision.await_count == 2
    assert response["payment_authority"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", ["authority", "boundary"])
async def test_absent_producer_is_pending(execution, missing):
    _, module, binding, _, _, boundary, kwargs, _ = execution
    kwargs[missing] = None
    response = await module.refund(None, binding, **kwargs)
    assert response["status"] == "pending" and response["message_ar"]
    assert response["next_actor"] == str(identifier(10))
    boundary.apply.assert_not_awaited()


@pytest.mark.asyncio
async def test_stale_does_not_reserve(execution):
    _, module, binding, order, _, boundary, kwargs, _ = execution
    order["revision"] = 2
    response = await module.refund(None, binding, **kwargs)
    assert response["code"] == "stale_revision"
    boundary.apply.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [{"amount_minor": 515000}, {"recipient_id": identifier(99)}])
async def test_fees_and_redirect_cannot_enter_refund(execution, change):
    contract, module, _, _, _, boundary, kwargs, _ = execution
    binding = financial(contract, **change)
    kwargs["authority"].decision.return_value = kwargs["authority"].decision.return_value.model_copy(update={"binding": binding})
    with pytest.raises(PublicError, match="financial_binding_mismatch"):
        await module.refund(None, binding, **kwargs)
    boundary.apply.assert_not_awaited()


@pytest.mark.asyncio
async def test_timeout_preserves_original_reference_for_retry(execution):
    _, module, binding, _, _, boundary, kwargs, _ = execution
    boundary.apply.side_effect = TimeoutError()
    pending = await module.refund(None, binding, **kwargs)
    assert pending["status"] == "pending" and pending["operation_key"] == binding.operation_key
    boundary.apply.side_effect = None
    assert (await module.refund(None, binding, **kwargs))["status"] == "succeeded"
    assert boundary.apply.await_args_list[0] == boundary.apply.await_args_list[1]


@pytest.mark.asyncio
async def test_replay_hook_rechecks_revocation(execution, monkeypatch):
    _, module, binding, _, authority, boundary, kwargs, tx = execution
    authority.decision.return_value = authority.decision.return_value.model_copy(update={"state": "denied"})

    async def replay(*args, **options):
        await options["retain_result"](tx, {"status": "succeeded"})

    monkeypatch.setattr(module, "command", replay)
    with pytest.raises(PublicError, match="current_authority_denied"):
        await module.refund(None, binding, **kwargs)
    boundary.apply.assert_not_awaited()


@pytest.mark.asyncio
async def test_callback_takes_order_before_existing_processor(lane_modules, monkeypatch):
    module = lane_modules("callback_entry", "services/orders/modules/allocation/commitment/callbacks.py")
    calls = []
    async def lock(tx, order):
        calls.append(("order", order))
    async def process(tx, body, request_id):
        calls.append(("processor", request_id))
        return {"status": "succeeded"}
    monkeypatch.setattr(module, "lock_order", lock)
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=identifier(3)))
    await module.apply_callback(tx, SimpleNamespace(attempt_id=identifier(11)), "synthetic", process)
    assert calls == [("order", identifier(3)), ("processor", "synthetic")]


@pytest.mark.asyncio
async def test_historical_receipt_uses_original_audit_without_stock_mutation(lane_modules):
    module = lane_modules("release_recovery", "services/orders/modules/allocation/commitment/recovery.py")
    original = datetime(2026, 11, 10, tzinfo=timezone.utc)
    tx = SimpleNamespace(fetch=AsyncMock(return_value=[dict(id=identifier(3), watch_id=identifier(4),
        revision=2, occurred_at=original)]), execute=AsyncMock())
    assert await module.recover_releases(tx) == 1
    query = tx.fetch.await_args.args[0]
    assert "NOT EXISTS (SELECT 1 FROM l13_payment_attempts" in query
    assert "FOR UPDATE OF o SKIP LOCKED" in query
    statement, *values = tx.execute.await_args.args
    assert statement.lstrip().startswith("INSERT INTO l13_unpaid_release_receipts")
    assert values == [identifier(3), identifier(4), 2, original]


def test_protocol_fixtures_validate_as_exact_contracts(modules):
    import json
    from pathlib import Path

    contract, _ = modules
    path = Path(__file__).resolve().parents[4] / "packages/contracts-orders/allocation/fixtures/guarded.v3.json"
    cases = json.loads(path.read_text())["cases"]
    assert {case["name"] for case in cases} == {"success", "denied", "stale", "lost_response"}
    for case in cases:
        request = contract.FinancialCommand.model_validate(case["request"])
        outcome = contract.GuardedResult.model_validate(case["result"])
        assert request.operation_key == outcome.operation_key
        assert outcome.message_en and outcome.message_ar


@pytest.mark.asyncio
async def test_hanging_producer_is_bounded_and_pending(execution, monkeypatch):
    import asyncio

    _, module, binding, _, authority, boundary, kwargs, _ = execution
    cancelled = []

    async def hang(*args, **options):
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.append(True)

    monkeypatch.setattr(module, "PROVIDER_TIMEOUT_SECONDS", 0.01)
    authority.decision.side_effect = hang
    outcome = await module.refund(None, binding, **kwargs)
    assert cancelled and outcome["status"] == "pending"
    boundary.apply.assert_not_awaited()


def job_binding(contract, **changes):
    common = financial(contract).model_dump()
    for name in ("kind", "recipient_id", "amount_minor", "receipt_id", "receipt_revision", "dispute_revision", "incident_revision", "currency", "refund_basis"):
        common.pop(name)
    return contract.JobBinding(**(common | dict(order_kind="customization_job", buyer_id=identifier(7),
        request_id=identifier(20), request_revision=2, assessment_id=identifier(21), assessment_revision=3,
        consent_revision=4, grant_id=identifier(22), grant_revision=5, accepted_terms_revision=6,
        accepted_line_ids=[identifier(23)], total_minor=500000) | changes))


@pytest.mark.parametrize("change", [{"organization_id": None}, {"grant_revision": 0},
    {"accepted_line_ids": []}, {"accepted_line_ids": [identifier(23), identifier(23)]},
    {"total_minor": True}, {"request_revision": 0}])
def test_job_requires_current_typed_scope(modules, change):
    with pytest.raises(ValidationError):
        job_binding(modules[0], **change)


@pytest.mark.asyncio
async def test_typed_allocation_bounds_body_before_invoking_authority(monkeypatch):
    from pathlib import Path

    from bt_runtime.modules import discover
    from fastapi import FastAPI, HTTPException

    tree = Path(__file__).resolve().parents[4]
    module = next(item for item in discover(tree / 'services/orders/modules') if item.id == 'L13.allocation')
    routes = getmodule(module.load('job_routes.py:read_binding'))
    app = FastAPI()
    app.include_router(routes.router)
    allocate = AsyncMock()
    monkeypatch.setattr(routes, 'allocate_job', allocate)

    async def denied():
        raise HTTPException(401)

    async def current():
        return SimpleNamespace(actor=SimpleNamespace(subject_id=identifier(1), organization_id=identifier(2)))

    app.dependency_overrides[routes.principal] = denied
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        path = '/internal/v3/job-allocations'
        assert (await client.post(path, content=b' ' * 8193)).status_code == 401
        app.dependency_overrides[routes.principal] = current
        assert (await client.post(path, content=b' ' * 8193)).status_code == 413
        assert (await client.post(path, content=b'{}')).status_code == 422
    allocate.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("order_kind", ["customization_job", "service_job"])
async def test_typed_job_receipt_requires_current_authority(database_url, monkeypatch, order_kind):
    import json
    from uuid import uuid4

    import jwt
    from bt_bulkheads import DependencyClient
    from bt_contracts.orders.allocation import guarded_v3 as contract
    from bt_events import OutboxRelay
    from bt_runtime.app.settings import Settings
    from cryptography.hazmat.primitives.asymmetric.rsa import generate_private_key
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
    from httpx import MockTransport, Response
    from service_app.bootstrap import CurrentSources, create_app
    from service_app.current_sources import JobSources
    from service_app.orders_kernel import command

    key = generate_private_key(public_exponent=65537, key_size=2048)
    public_key = key.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo).decode()
    binding = job_binding(contract, order_kind=order_kind)
    settings = Settings(service_name="orders", database_url=database_url, service_auth_public_key=public_key)
    proof = contract.CurrentJobDecision(binding=binding, state="authorized", seller_id=identifier(9),
        seller_type="brand", next_actor=identifier(10), next_review_at=datetime(2026, 11, 18, tzinfo=timezone.utc),
        money=dict(order_kind=binding.order_kind, currency="USD", price_minor=500000, buyer_fee_minor=0,
            seller_commission_minor=25000, seller_net_minor=475000, shipping_minor=0, tax_minor=0,
            payable_minor=500000, refundable_max_minor=500000))
    actor = SimpleNamespace(subject_id=binding.actor_id, organization_id=binding.organization_id)

    async def principal():
        return SimpleNamespace(actor=actor)

    async def legacy_receipt(tx):
        return {"status": "denied", "code": "stale_revision"}

    authority = JobSources(None, None)
    authority.decision = AsyncMock(return_value=proof)
    app = create_app(settings, current_sources=CurrentSources(job_allocation_authority=authority))
    registered = {module.id: module for module in app.state.modules}
    legacy = getmodule(registered["L08.allocation"].load("routes.py:operation"))
    typed = getmodule(registered["L13.allocation"].load("job_routes.py:original_job_allocation"))
    app.dependency_overrides[legacy.principal] = principal
    app.dependency_overrides[typed.principal] = principal
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=1)
    try:
        app.state.pool = pool
        collision = binding.model_copy(update={"watch_id": uuid4(), "grant_id": uuid4(),
            "request_id": uuid4(), "operation_key": "job:order-collision"})

        async def prepare(selected):
            await pool.execute(
                """INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode)
                   VALUES($1,$2,$3,$4,1,'seller_base')""",
                selected.watch_id, uuid4(), proof.seller_id, selected.organization_id,
            )
            if order_kind=="customization_job":
                base = uuid4()
                await pool.execute('''INSERT INTO l24_customization_seller_bases(operation_id,request_id,request_revision,
                    buyer_id,brand_id,watch_id,watch_revision,source_revision,seller_actor_id,request,command,catalog_ack)
                    VALUES($1,$2,$3,$4,$5,$6,1,1,$7,$8::jsonb,'{}','{}')''',base,selected.request_id,selected.request_revision,
                    selected.buyer_id,selected.organization_id,selected.watch_id,proof.seller_id,
                    json.dumps({'physical_condition':{'condition':'Sealed','accessories':[],'custodian_id':str(proof.seller_id)}}))
                await pool.execute("UPDATE l08_watches SET status='fenced',source_kind='customization_seller_base',"
                    "source_id=$1 WHERE id=$2",base,selected.watch_id)

        async def accept(selected):
            from service_app.customization_return import Acceptance, scope
            value = Acceptance(**scope(selected),terms={'mode':'deliver','address':'Agreed delivery address',
                'recipient_id':selected.buyer_id,'accepted_window_hours':168})
            await pool.execute('INSERT INTO l24_customization_return_acceptances VALUES($1,$2,$3,$4::jsonb,NULL)',
                selected.buyer_id,selected.operation_key,selected.order_id,value.model_dump_json())

        await prepare(binding)
        await prepare(collision)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            path = contract.ALLOCATION_TRANSPORT["command"]
            jobs = getmodule(registered["L13.allocation"].load("jobs.py:allocate_job"))
            if order_kind=="customization_job":
                missing = await client.post(path,json=binding.model_dump(mode="json"),
                    headers={"Idempotency-Key":binding.operation_key})
                assert missing.status_code==409 and 'customization_return_terms_required' in missing.text
                assert not await pool.fetchval('SELECT 1 FROM l08_orders WHERE id=$1',binding.order_id)
                await accept(binding)
                await accept(collision)
            with monkeypatch.context() as failure:
                failure.setattr(jobs, "ensure_payment_notice", AsyncMock(
                    side_effect=PublicError("test_notice_failure", "Test notice failure.", status=503),
                ))
                failed = await client.post(path, json=binding.model_dump(mode="json"),
                                           headers={"Idempotency-Key": binding.operation_key})
                assert failed.status_code == 503
            assert not await pool.fetchval(
                "SELECT 1 FROM l13_job_grant_redemptions WHERE grant_id=$1", binding.grant_id,
            )
            assert not await pool.fetchval("SELECT 1 FROM l08_orders WHERE id=$1", binding.order_id)
            created = await client.post(path, json=binding.model_dump(mode="json"),
                                        headers={"Idempotency-Key": binding.operation_key})
            assert created.status_code == 200
            receipt = created.json()
            assert receipt["order"]["id"] == str(binding.order_id)
            assert receipt["order"]["quote_revision"] == binding.quote_revision
            assert await pool.fetchval(
                "SELECT operation_key FROM l13_job_grant_redemptions WHERE grant_id=$1", binding.grant_id,
            ) == binding.operation_key

            authority.decision.return_value = proof.model_copy(update={"binding": collision})
            conflicted = await client.post(path, json=collision.model_dump(mode="json"),
                                           headers={"Idempotency-Key": collision.operation_key})
            assert conflicted.status_code == 409
            assert await pool.fetchval("SELECT status FROM l08_watches WHERE id=$1", collision.watch_id) == (
                'fenced' if order_kind=='customization_job' else 'available')
            assert not await pool.fetchval(
                "SELECT 1 FROM l13_job_grant_redemptions WHERE grant_id=$1", collision.grant_id,
            )
            stale = binding.model_copy(update={"operation_key": "job:stale"})
            authority.decision.return_value = proof.model_copy(update={"binding": stale})
            denied = await client.post(path, json=stale.model_dump(mode="json"),
                                       headers={"Idempotency-Key": stale.operation_key})
            assert denied.status_code == 200
            assert denied.json()["status"] == "denied"

            authority.decision.return_value = proof
            lookup = contract.ALLOCATION_TRANSPORT["lookup"].format(operation=binding.operation_key)
            assert (await client.get(lookup)).json() == receipt
            for result in (receipt, denied.json()):
                assert (await client.get(f"/v1/operations/{result['id']}")).status_code == 404

            authority.decision.return_value = proof.model_copy(update={"state": "denied"})
            assert (await client.get(lookup)).status_code == 403
            authority.decision.side_effect = PermissionError("test-source-denial")
            retry = await client.post(path, json=binding.model_dump(mode="json"),
                                      headers={"Idempotency-Key": binding.operation_key})
            assert retry.status_code == 403
            fresh = binding.model_copy(update={"operation_key": "job:revoked"})
            refused = await client.post(path, json=fresh.model_dump(mode="json"),
                                        headers={"Idempotency-Key": fresh.operation_key})
            assert refused.status_code == 403
            assert (await client.get(lookup)).status_code == 404
            exact = await client.post("/v3/job-allocations/lookup", json=binding.model_dump(mode="json"))
            assert exact.status_code == 404

            authority.decision.side_effect = None
            authority.decision.return_value = proof
            assert (await client.get(lookup)).json() == receipt
            assert await pool.fetchval("SELECT count(*) FROM l08_orders WHERE watch_id=$1", binding.watch_id) == 1

            actor.organization_id = None
            assert (await client.get(lookup)).status_code == 404
            assert (await client.get(f"/v1/operations/{receipt['id']}")).status_code == 404

            regular = await command(pool, f"user:{binding.actor_id}", "test-legacy-operation",
                                    "reserve", {}, legacy_receipt, request_id="test-legacy-request")
            assert (await client.get(f"/v1/operations/{regular['id']}")).json() == regular

            # A receiver acceptance alone leaves the order outside the payment window.
            assert await pool.fetchval("SELECT state FROM l08_orders WHERE id=$1", binding.order_id) == (
                "awaiting_notification"
            )
            delivered = []

            def receive(request):
                assert request.url.path == "/internal/v3/payment-events"
                delivered.append(json.loads(request.content))
                return Response(200, json={"accepted": True})

            adapter = getmodule(legacy.reservation_notice).InboxDestination
            dependency = DependencyClient("communications", "http://communications", transport=MockTransport(receive))
            try:
                relay = OutboxRelay(pool, {"communications": adapter(dependency)}, headers=lambda _: {})
                assert await relay.tick() == 1
            finally:
                await dependency.aclose()
            event, = delivered
            assert event["data"] == {"order_id": str(binding.order_id), "buyer_id": str(binding.buyer_id),
                                     "order_revision": receipt["order"]["revision"]}
            assert await pool.fetchval("SELECT deadline FROM l08_orders WHERE id=$1", binding.order_id) is None

            notified_at = await pool.fetchval("SELECT clock_timestamp()")
            token = jwt.encode({
                "sub": "communications", "type": "service", "aud": "orders", "iss": settings.auth_issuer,
                "iat": int(notified_at.timestamp()), "exp": int(notified_at.timestamp()) + 60,
            }, key, algorithm="RS256")
            notice = {"event_id": event["id"], "order_id": str(binding.order_id), "buyer_id": str(binding.buyer_id),
                      "notice_id": str(uuid4()), "notified_at": notified_at.isoformat(), "verified_delivery_recorded": True}
            for _ in range(2):
                acknowledged = await client.post("/internal/v3/payment-notices", json=notice,
                                                 headers={"Authorization": "Bearer " + token})
                assert acknowledged.status_code == 200
                assert acknowledged.json()["order"]["state"] == "awaiting_payment"
                assert acknowledged.json()["order"]["revision"] == receipt["order"]["revision"] + 1
            assert await pool.fetchval("SELECT notice_id FROM l13_payment_notices WHERE order_id=$1",
                                       binding.order_id) == UUID(notice["notice_id"])
            assert await pool.fetchval("SELECT deadline FROM l08_orders WHERE id=$1", binding.order_id) > notified_at
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("watch_change,denial", [({}, None), ({"revision": 2}, "stale_revision"),
    ({"status": "reserved"}, "watch_committed"), (None, "watch_unknown")])
@pytest.mark.parametrize("authorized", [True, False])
async def test_typed_job_allocates_once_with_original_bindings_and_no_clock(modules, lane_modules, monkeypatch, watch_change, denial, authorized):
    contract, _ = modules
    module = lane_modules("typed_jobs", "services/orders/modules/allocation/commitment/jobs.py")
    binding = job_binding(contract)
    watch = dict(id=binding.watch_id, listing_id=identifier(30), revision=1,
                 listing_revision=2, status="available", is_demo=True)
    order = dict(id=binding.order_id, watch_id=binding.watch_id, listing_id=watch["listing_id"],
        buyer_id=binding.buyer_id, seller_id=identifier(9), organization_id=binding.organization_id,
        quote_id=binding.quote_id, state="awaiting_notification", currency="USD", total_minor=500000,
        deadline=None, notified_at=None, revision=1, is_demo=True, order_kind=binding.order_kind)
    proof = contract.CurrentJobDecision(binding=binding, state="authorized", seller_id=identifier(9),
        seller_type="brand", next_actor=identifier(10), next_review_at=datetime(2026, 11, 18, tzinfo=timezone.utc),
        money=dict(order_kind=binding.order_kind,currency="USD",price_minor=500000,buyer_fee_minor=0,
            seller_commission_minor=25000,seller_net_minor=475000,shipping_minor=0,tax_minor=0,
            payable_minor=500000,refundable_max_minor=500000))
    authority = SimpleNamespace(decision=AsyncMock(return_value=proof))
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=order), execute=AsyncMock())
    monkeypatch.setattr(module, "lock_watch", AsyncMock(return_value=watch))
    monkeypatch.setattr(module, "retain", AsyncMock())
    accepted, anchor = object(), {'kind':'seller_base','custodian_id':str(order['seller_id'])}
    monkeypatch.setattr(module, 'acceptance_for', AsyncMock(return_value=accepted))
    monkeypatch.setattr(module, 'anchor_for', AsyncMock(return_value=anchor))
    monkeypatch.setattr(module, 'retain_customization_return', AsyncMock())
    monkeypatch.setattr(module, "ensure_payment_notice", AsyncMock())
    monkeypatch.setattr(module, "audit", AsyncMock())
    if watch_change is None:
        module.lock_watch.side_effect = PublicError("watch_unknown", "Watch not found.", status=404)
    else:
        watch.update(watch_change)
    grant = {"usable": True}

    @asynccontextmanager
    async def savepoint():
        usable = grant["usable"]
        try:
            yield
        except BaseException:
            grant["usable"] = usable
            raise

    tx.transaction = savepoint
    async def decision(tx, supplied, *, recovery):
        assert supplied == binding
        if not authorized:
            return proof.model_copy(update={"state": "denied"})
        if not recovery:
            assert grant["usable"]
            grant["usable"] = False
        return proof
    authority.decision.side_effect = decision
    receipts = {}
    async def command(pool, actor, key, action, payload, apply, **options):
        if key not in receipts:
            receipts[key] = {"id": str(identifier(99)), **await apply(tx)}
        await options["retain_result"](tx, receipts[key])
        return receipts[key]
    monkeypatch.setattr(module, "command", command)
    if not authorized:
        with pytest.raises(PublicError) as refused:
            await module.allocate_job(None, binding, request_id="synthetic", authority=authority)
        assert (refused.value.status, refused.value.code) == (403, "job_authority_unavailable")
        authority.decision.side_effect = PermissionError("test-source-denial")
        with pytest.raises(PublicError, match="job_permission_denied") as revoked:
            await module.allocate_job(None, binding, request_id="synthetic", authority=authority)
        assert revoked.value.status == 403
        module.lock_watch.assert_not_awaited()
        assert not receipts and grant["usable"]
        return
    if denial == "watch_unknown":
        with pytest.raises(module.PublicError) as stale:
            await module.allocate_job(None, binding, request_id="synthetic", authority=authority)
        assert (stale.value.status, stale.value.code) == (404, denial)
        assert not receipts
        authority.decision.assert_awaited_once_with(tx, binding, recovery=False)
        assert grant["usable"]
        return
    for _ in range(2):
        outcome = await module.allocate_job(None, binding, request_id="synthetic", authority=authority)
        if denial:
            assert outcome["status"] == "denied" and outcome["code"] == denial
            assert grant["usable"] is True
            assert sum(not call.kwargs["recovery"] for call in authority.decision.await_args_list) == 1
            tx.fetchrow.assert_not_awaited()
            assert all("INSERT INTO l13_job_denial_bindings" in call.args[0]
                       for call in tx.execute.await_args_list)
            module.retain.assert_not_awaited()
            module.ensure_payment_notice.assert_not_awaited()
            module.audit.assert_not_awaited()
            continue
        assert grant["usable"] is False
        assert outcome["order"]["state"] == "awaiting_notification"
        assert outcome["order"]["deadline"] is None
    if not denial:
        module.retain_customization_return.assert_awaited_once_with(tx,binding,accepted,anchor)
    if denial:
        original = receipts[binding.operation_key]
        saved = tx.execute.await_args.args
        assert saved[1] == UUID(original["id"])

        @asynccontextmanager
        async def transaction(pool):
            yield tx

        async def lookup(command, receipt_id, actor_id, organization_id, operation_key):
            assert "FROM l13_job_denial_bindings" in command
            if (receipt_id, actor_id, organization_id, operation_key) == (
                saved[1], str(binding.actor_id), str(binding.organization_id), binding.operation_key,
            ):
                return saved[2]

        monkeypatch.setattr(module, "unit_of_work", transaction)
        monkeypatch.setattr(module, "operation", AsyncMock(return_value=original))
        tx.fetchval = AsyncMock(side_effect=lookup)

        async def lock_after_authority(transaction, watch_id):
            authority.decision.assert_awaited_once_with(transaction, binding, recovery=True)
            assert watch_id == binding.watch_id
            return watch

        module.lock_watch.side_effect = lock_after_authority
        authority.decision.reset_mock()
        assert await module.recover_job(
            None, binding.operation_key, binding.actor_id, binding.organization_id, authority=authority,
        ) == original
        authority.decision.reset_mock()
        assert await module.lookup_job(None, binding, authority=authority) == original
        with pytest.raises(PublicError, match="operation_unknown"):
            await module.lookup_job(
                None, binding.model_copy(update={"quote_revision": binding.quote_revision + 1}), authority=authority,
            )
        with pytest.raises(PublicError, match="operation_unknown"):
            await module.recover_job(
                None, binding.operation_key, binding.actor_id, identifier(99), authority=authority,
            )
        authority.decision.return_value = proof.model_copy(update={"state": "denied"})
        authority.decision.side_effect = None
        with pytest.raises(PublicError, match="job_permission_denied"):
            await module.lookup_job(None, binding, authority=authority)
        authority.decision.side_effect = PermissionError("test-source-denial")
        with pytest.raises(PublicError, match="operation_unknown") as exact:
            await module.lookup_job(None, binding, authority=authority)
        with pytest.raises(PublicError, match="operation_unknown") as recovered:
            await module.recover_job(
                None, binding.operation_key, binding.actor_id, binding.organization_id, authority=authority,
            )
        assert exact.value.status == recovered.value.status == 404
        assert grant["usable"]
        return
    tx.fetchrow.assert_awaited_once()
    module.retain.assert_awaited_once()
    assert module.retain.await_args.args[2]["accepted_line_ids"] == [str(identifier(23))]
    stored = [call.args for call in tx.execute.await_args_list if "l13_job_bindings" in call.args[0]]
    import json
    assert json.loads(stored[0][2]) == binding.model_dump(mode="json")
    assignment, = [
        call.args for call in tx.execute.await_args_list if "l13_payment_recovery_assignments" in call.args[0]
    ]
    assert assignment[1:] == (binding.order_id, proof.next_actor)
    module.ensure_payment_notice.assert_awaited_once_with(tx, order, "synthetic")


@pytest.mark.asyncio
async def test_lookup_timeout_is_bilingual_unavailable(execution, monkeypatch):
    import asyncio
    import bt_runtime.app.db as database

    _, module, binding, _, authority, _, _, tx = execution
    @asynccontextmanager
    async def transaction(pool):
        yield tx
    async def hang(*args, **kwargs):
        await asyncio.Event().wait()
    monkeypatch.setattr(database, "unit_of_work", transaction)
    monkeypatch.setattr(module, "PROVIDER_TIMEOUT_SECONDS", 0.01)
    authority.decision.side_effect = hang
    with pytest.raises(PublicError, match="authority_unavailable"):
        await module.lookup(None, binding, authority=authority)


@pytest.mark.asyncio
async def test_lookup_different_binding_cannot_recover_another_receipt(execution, monkeypatch):
    import bt_runtime.app.db as database

    _, module, binding, _, authority, _, _, tx = execution
    @asynccontextmanager
    async def transaction(pool):
        yield tx
    tx.fetchrow = AsyncMock(return_value={"digest": "different"})
    monkeypatch.setattr(database, "unit_of_work", transaction)
    reader = AsyncMock()
    monkeypatch.setattr(module, "operation", reader)
    with pytest.raises(PublicError, match="idempotency_conflict"):
        await module.lookup(None, binding, authority=authority)
    reader.assert_not_awaited()


@pytest.mark.parametrize("basis", ["pre_dispatch", "failure_exception"])
def test_refund_can_bind_recorded_exception_without_invented_receipt(modules, basis):
    binding = financial(modules[0], refund_basis=basis, receipt_id=None, receipt_revision=None)
    assert binding.receipt_id is None and binding.refund_basis == basis


@pytest.mark.parametrize("change", [dict(kind="release"), dict(refund_basis="controlled_return"),
    dict(kind="release", refund_basis="pre_dispatch")])
def test_release_and_controlled_return_require_actual_receipt(modules, change):
    with pytest.raises(ValidationError):
        financial(modules[0], receipt_id=None, receipt_revision=None, **change)


@pytest.mark.asyncio
@pytest.mark.parametrize(('scope', 'status'), [('foreign', 404), ('revoked', 404), ('current', 409)])
async def test_typed_allocation_conflict_requires_current_original_scope(
    modules, lane_modules, monkeypatch, scope, status,
):
    from service_app import orders_kernel

    contract, _ = modules
    jobs = lane_modules('typed_jobs', 'services/orders/modules/allocation/commitment/jobs.py')
    original = job_binding(contract)
    changed = original.model_copy(update={
        'expected_revision': original.expected_revision + 1,
        'organization_id': identifier(100) if scope == 'foreign' else original.organization_id,
    })
    tx = SimpleNamespace(
        fetchrow=AsyncMock(return_value={
            'digest': 'test-original-digest',
            'result': {'order': {'id': str(original.order_id)}},
        }),
        fetchval=AsyncMock(return_value=None if scope == 'foreign' else original.model_dump(mode='json')),
        execute=AsyncMock(),
    )

    @asynccontextmanager
    async def transaction(pool, *, lock_key):
        assert lock_key == f'l08-op:user:{original.actor_id}:{original.operation_key}'
        yield tx

    monkeypatch.setattr(orders_kernel, 'unit_of_work', transaction)
    monkeypatch.setattr(jobs, 'lock_watch', AsyncMock())
    authority = SimpleNamespace(decision=AsyncMock())
    if scope == 'revoked':
        authority.decision.side_effect = PermissionError
    elif scope == 'current':
        authority.decision.return_value = contract.CurrentJobDecision(
            binding=original, state='authorized', seller_id=identifier(9),
            seller_type='brand', next_actor=identifier(10),
            next_review_at=datetime(2026, 11, 18, tzinfo=timezone.utc),
            money=dict(order_kind=original.order_kind, currency='USD', price_minor=500000,
                       buyer_fee_minor=0, seller_commission_minor=25000, seller_net_minor=475000,
                       shipping_minor=0, tax_minor=0, payable_minor=500000, refundable_max_minor=500000),
        )

    async def lock_after_authority(transaction, watch_id):
        authority.decision.assert_awaited_once_with(transaction, original, recovery=True)
        assert watch_id == original.watch_id

    jobs.lock_watch.side_effect = lock_after_authority
    with pytest.raises(PublicError) as error:
        await jobs.allocate_job(None, changed, request_id='test-retry', authority=authority)
    assert error.value.status == status
    assert error.value.code == ('idempotency_conflict' if status == 409 else 'operation_unknown')
    assert tx.fetchval.await_args.args[1:] == (
        str(original.order_id), str(changed.actor_id), str(changed.organization_id), original.operation_key,
    )
    if scope == 'foreign':
        authority.decision.assert_not_awaited()
    else:
        authority.decision.assert_awaited_once_with(tx, original, recovery=True)
    if scope == 'current':
        jobs.lock_watch.assert_awaited_once_with(tx, original.watch_id)
    else:
        jobs.lock_watch.assert_not_awaited()
    tx.execute.assert_not_awaited()
