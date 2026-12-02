"""A buyer's consent withdrawal reaches Orders: it holds that request's customization jobs and then says so."""
import json
import time
from uuid import uuid4

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio
from bt_events import EventEnvelope
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

WITHDRAWN = "eligibility.consent-withdrawal-requested.v1"


@pytest_asyncio.fixture
async def orders(database_access):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode()
    settings = Settings(database_url=database_access.runtime_url, service_name="orders", service_auth_public_key=public)
    app = create_app(settings)
    app.state.pool = await db.create_pool(database_access.runtime_url)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")
    owner = await asyncpg.connect(database_access.owner_url)

    def token(**patch):
        now = int(time.time())
        claims = {"sub": "eligibility", "iss": settings.auth_issuer, "aud": "orders", "iat": now, "exp": now + 60,
                  "type": "service"}
        return "Bearer " + jwt.encode(claims | patch, key, algorithm="RS256")

    async def job(buyer, request, revision, kind="customization_job", state="awaiting_payment"):
        order, watch, quote, seller, org = [uuid4() for _ in range(5)]
        await owner.execute(
            """INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode,status,
            source_id,source_kind,revision) VALUES($1,$2,$3,$4,1,'fixed','reserved',$5,'service_job',2)""",
            watch, uuid4(), seller, org, order)
        await owner.execute(
            """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,organization_id,quote_id,state,currency,
            total_minor,order_kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'USD',420000,$9)""",
            order, watch, uuid4(), buyer, seller, org, quote, state, kind)
        binding = {"operation_key": "job:" + str(order), "actor_id": str(buyer), "organization_id": str(org),
                   "order_id": str(order), "watch_id": str(watch), "expected_revision": 1, "quote_id": str(quote),
                   "order_kind": kind, "buyer_id": str(buyer), "request_id": str(request),
                   "request_revision": revision, "consent_revision": 1}
        await owner.execute("INSERT INTO l13_job_bindings(order_id,binding) VALUES($1,$2::jsonb)", order,
                            json.dumps(binding))
        return order

    def event(buyer, request, revision, consent=None, consent_revision=2):
        consent = consent or uuid4()
        return EventEnvelope(type=WITHDRAWN, source="eligibility", subject=str(consent), request_id="proof", data={
            "consent_id": str(consent), "buyer_id": str(buyer), "brand_id": str(uuid4()), "request_id": str(request),
            "request_revision": revision, "revision": consent_revision, "status": "withdrawal_pending"})

    async def send(item, **patch):
        return await client.post("/internal/v1/events", json=item.model_dump(mode="json"),
                                 headers={"Authorization": token(**patch)})

    async with app.router.lifespan_context(app):
        yield type("Orders", (), dict(owner=owner, job=job, event=event, send=send, app=app))
    await client.aclose()
    await owner.close()
    await app.state.pool.close()


async def holds(orders, order):
    return await orders.owner.fetch("SELECT kind FROM l19_order_work_holds WHERE order_id=$1", order)


@pytest.mark.asyncio
async def test_a_withdrawal_holds_that_requests_customization_jobs_and_then_acknowledges(orders):
    buyer, request = uuid4(), uuid4()
    mine = await orders.job(buyer, request, 3)
    other_revision = await orders.job(buyer, request, 4)
    other_buyer = await orders.job(uuid4(), request, 3)
    repair = await orders.job(buyer, request, 3, kind="service_job")
    item = orders.event(buyer, request, 3)

    first = await orders.send(item)
    assert first.status_code == 200 and first.json() == {"accepted": True}
    assert [row["kind"] for row in await holds(orders, mine)] == ["consent_withdrawn"]
    for untouched in (other_revision, other_buyer, repair):
        assert await holds(orders, untouched) == []
    states = await orders.owner.fetch("SELECT id,state FROM l08_orders WHERE id=ANY($1)", [mine, repair])
    assert {row["state"] for row in states} == {"awaiting_payment"}

    sent = [(row["destination"], json.loads(row["envelope"])) for row in await orders.owner.fetch("SELECT * FROM outbox")]
    fenced = [(to, env) for to, env in sent if env["type"] == "orders.consent-fenced.v1"]
    assert len(fenced) == 1 and fenced[0][0] == "eligibility"
    assert fenced[0][1]["data"] == {"consent_id": item.data["consent_id"], "revision": 2}

    again = await orders.send(item)
    assert again.json() == {"accepted": False}
    assert len(await holds(orders, mine)) == 1


@pytest.mark.asyncio
async def test_only_eligibility_with_a_service_token_may_withdraw(orders):
    item = orders.event(uuid4(), uuid4(), 1)
    assert (await orders.send(item, type="access")).status_code == 403
    assert (await orders.send(item, sub="catalog")).status_code == 403
    assert (await orders.send(item, aud="catalog")).status_code == 401
    assert await orders.owner.fetchval("SELECT count(*) FROM outbox") == 0


@pytest.mark.asyncio
async def test_a_fenced_request_revision_refuses_a_new_customization_allocation_but_not_a_new_revision(orders):
    from bt_contracts.orders.allocation.guarded_v3 import JobBinding
    from bt_contracts_core.errors import PublicError

    allocate_job = next(m for m in orders.app.state.modules if m.id == "L08.allocation").load(
        "commitment/jobs.py:allocate_job")

    buyer, request = uuid4(), uuid4()
    await orders.send(orders.event(buyer, request, 3))

    def binding(revision):
        return JobBinding(
            operation_key="job:" + str(uuid4()), actor_id=uuid4(), organization_id=uuid4(), order_id=uuid4(),
            watch_id=uuid4(), expected_revision=1, source_id=uuid4(), source_revision=1, quote_id=uuid4(),
            quote_revision=1, policy_revision=1, order_kind="customization_job", buyer_id=buyer, request_id=request,
            request_revision=revision, assessment_id=uuid4(), assessment_revision=1, consent_revision=1,
            grant_id=uuid4(), grant_revision=1, accepted_terms_revision=1, accepted_line_ids=[uuid4()],
            total_minor=1000, **{"currency": "USD"},
        )

    with pytest.raises(PublicError) as refused:
        await allocate_job(orders.app.state.pool, binding(3), request_id="proof", authority=None)
    assert refused.value.code == "consent_withdrawn"
    with pytest.raises(PublicError) as other:
        await allocate_job(orders.app.state.pool, binding(4), request_id="proof", authority=None)
    assert other.value.code != "consent_withdrawn"
    assert await orders.owner.fetchval("SELECT count(*) FROM l08_orders WHERE buyer_id=$1", buyer) == 0


@pytest.mark.asyncio
async def test_the_fence_record_is_permanent(orders):
    buyer, request = uuid4(), uuid4()
    await orders.send(orders.event(buyer, request, 1))
    with pytest.raises(asyncpg.PostgresError):
        await orders.owner.execute("DELETE FROM l20_consent_withdrawals WHERE buyer_id=$1", buyer)


@pytest.mark.asyncio
async def test_the_buyers_own_order_reads_carry_the_hold_kind_and_time(orders):
    with_holds = next(m for m in orders.app.state.modules if m.id == "L08.allocation").load("routes.py:with_holds")
    buyer, request = uuid4(), uuid4()
    held = await orders.job(buyer, request, 3)
    free = await orders.job(buyer, request, 4)
    sale = await orders.job(buyer, request, 3, kind="sale")
    await orders.send(orders.event(buyer, request, 3))
    views = [{"id": str(order), "order_kind": kind} for order, kind in ((held, "customization_job"),
                                                                        (free, "customization_job"), (sale, "sale"))]
    first, second, third = await with_holds(orders.app.state.pool, views)
    assert first["hold_kind"] == "consent_withdrawn" and first["held_since"]
    assert (second["hold_kind"], second["held_since"]) == (None, None)
    assert "hold_kind" not in third
