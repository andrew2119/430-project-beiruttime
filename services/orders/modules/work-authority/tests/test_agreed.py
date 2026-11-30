"""A customer's agreement to a repair price opens one job, made on an isolated Orders database."""
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

ROWS = ("l08_watches", "l08_orders", "l13_job_bindings", "l13_payment_notices", "l08_audit", "outbox")


@pytest.mark.asyncio
async def test_an_agreed_price_opens_one_job(database_access, monkeypatch):
    monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", rsa.generate_private_key(
        public_exponent=65537, key_size=2048).private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption()).decode())
    app = create_app(Settings(database_url=database_access.runtime_url, service_name="orders"))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    buyer, other, author, business, rival, quote_id, case, assessment, line = (uuid4() for _ in range(9))
    quote = {
        "id": str(quote_id), "revision": 1, "kind": "repair", "currency": "USD", "buyer_id": str(buyer),
        "organization_id": str(business), "author_id": str(author), "source_id": str(case), "source_revision": 2,
        "assessment_id": str(assessment), "assessment_revision": 1, "policy": {"revision": 2}, "state": "issued",
        "decision": None, "return_fee_minor": 1500,
    }
    accepted = {"state": "accepted", "decision": {
        "state": "accepted", "selected_line_ids": [str(line)],
        "amounts": {"payable_minor": 20000, "seller_commission_minor": 1000, "seller_net_minor": 19000},
        "accepted_fee_lines": {"assessment": False, "return_transport": True},
    }}
    shop = {"id": str(business), "kind": "dealer", "capabilities": ["sales", "servicing"], "state": "active",
            "sample": True}
    pricing_status, current_status = [200], [200]
    quotes = {str(quote_id): quote}

    def peers(request):
        signed_in = {"Bearer buyer": buyer, "Bearer other": other}.get(request.headers.get("Authorization"))
        path = request.url.path
        if signed_in is None and not path.endswith("/validation"):
            return httpx.Response(401)
        if path == "/internal/v1/principal":
            organization = request.url.params.get("organization_id")
            return httpx.Response(200, json={
                "actor": {"subject_id": str(signed_in), "session_id": "proof", "organization_id": organization},
                "roles": ["buyer"], "permissions": [], "organizations": [], "organization_grants": [],
            })
        if path == f"/v1/businesses/{business}":
            return httpx.Response(200, json=shop)
        if path == f"/v1/businesses/{rival}":
            return httpx.Response(200, json=shop | {"id": str(rival)})
        if path.startswith("/v1/repair-quotes/"):
            return httpx.Response(pricing_status[0], json=quotes[path.rsplit("/", 1)[1]])
        if path.startswith("/internal/v3/quotes/") and path.endswith("/validation"):
            assert request.url.params["buyer_id"] == str(buyer) and request.url.params["job_hold"] == "true"
            return httpx.Response(current_status[0], json={})
        return httpx.Response(404)

    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(peers))
        for name in ("identity", "catalog", "pricing", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")

    async def agree(who="buyer", quoted=quote_id, **params):
        return await client.post("/v1/work-authority/jobs/from-quote", json={"quote_id": str(quoted)},
                                 params=params, headers={"Authorization": "Bearer " + who})

    def replaced(**change):
        """Another agreed price of this request, replacing the first one."""
        value = quote | {"id": str(uuid4()), "revision": quote["revision"] + len(quotes)} | change
        quotes[value["id"]] = value
        return value["id"]

    async def counts():
        return {table: await owner.fetchval(f"SELECT count(*) FROM {table}") for table in ROWS}

    def refused(response, status, code):
        assert (response.status_code, response.json()["error"]["code"]) == (status, code), response.text

    try:
        before = await counts()
        refused(await agree(), 409, "quote_not_accepted")
        quote.update(accepted)
        assert (await agree("other")).status_code == 404
        assert (await agree("nobody")).status_code == 401
        assert (await agree(organization_id=str(business))).status_code == 403
        shop["state"] = "revoked"
        refused(await agree(), 409, "business_unavailable")
        shop.update(state="active", capabilities=["sales"])
        refused(await agree(), 409, "business_unavailable")
        shop["capabilities"] = ["sales", "servicing"]
        pricing_status[0] = 503
        refused(await agree(), 503, "job_source_unavailable")
        pricing_status[0] = 200
        current_status[0] = 409
        refused(await agree(), 409, "pricing_denied")
        current_status[0] = 503
        refused(await agree(), 503, "pricing_unavailable")
        current_status[0] = 200
        assert await counts() == before

        opened = await agree()
        assert opened.status_code == 200, opened.text
        assert opened.json()["created"] is True and opened.json()["state"] == "awaiting_notification"
        order = await owner.fetchrow(
            """SELECT o.buyer_id,o.seller_id,o.organization_id,o.order_kind,o.total_minor,o.quote_id,o.is_demo,
            w.status AS watch_status FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id WHERE o.id=$1::uuid""",
            opened.json()["order_id"])
        assert dict(order) == {
            "buyer_id": buyer, "seller_id": author, "organization_id": business, "order_kind": "service_job",
            "total_minor": 20000, "quote_id": quote_id, "is_demo": True, "watch_status": "reserved",
        }
        held = await owner.fetchrow("SELECT watch_id,listing_id FROM l08_orders WHERE id=$1::uuid",
                                    opened.json()["order_id"])
        for path in (f"/v1/watches/{held['watch_id']}/availability",
                     f"/v1/listings/{held['listing_id']}/availability"):
            assert (await client.get(path)).status_code == 404

        assert await owner.fetchval(
            "SELECT snapshot->>'return_fee_minor' FROM l13_order_quotes WHERE order_id=$1::uuid",
            opened.json()["order_id"]) == "1500"

        made = await counts()
        assert made["l13_job_bindings"] == before["l13_job_bindings"] + 1
        assert made["l13_payment_notices"] == before["l13_payment_notices"] + 1

        # An open job is still answered after its price stops being current.
        current_status[0] = 409
        again = await agree()
        assert again.json() == opened.json() | {"created": False}
        assert await counts() == made
        current_status[0] = 200

        # A replacing price opens nothing while the first job can still be paid, even for a new diagnosis.
        refused(await agree(quoted=replaced()), 409, "job_already_open")
        refused(await agree(quoted=replaced(assessment_revision=2)), 409, "job_already_open")
        # Nor does another business's price for the same request.
        refused(await agree(quoted=replaced(organization_id=str(rival), assessment_id=str(uuid4()))),
                409, "job_already_open")
        assert await counts() == made

        # Once paid, the same diagnosis still opens no second job; new diagnosed work does.
        first = opened.json()["order_id"]
        # A real held payment: a confirmed attempt and its exactly balanced journal group,
        # written together because the database only accepts them as one change.
        attempt, group = uuid4(), uuid4()
        async with owner.transaction():
            await owner.execute("""INSERT INTO l13_payment_recovery_assignments(order_id,operator_id)
                VALUES($1::uuid,$2) ON CONFLICT DO NOTHING""", first, uuid4())
            await owner.execute("""INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,
                currency,total_minor,route,reference,state) SELECT $2,id,buyer_id,quote_id,1,currency,total_minor,
                'card',$3,'confirmed' FROM l08_orders WHERE id=$1::uuid""", first, attempt, "proof-" + str(attempt))
            await owner.execute("""INSERT INTO l13_journal_groups(id,order_id,attempt_id,currency,total_minor)
                SELECT $2,id,$3,currency,total_minor FROM l08_orders WHERE id=$1::uuid""", first, group, attempt)
            await owner.execute("""INSERT INTO l13_journal_entries(group_id,account,amount_minor)
                VALUES($1,'simulated_clearing',20000),($1,'buyer_held',-20000)""", group)
            await owner.execute("UPDATE l08_orders SET state='paid_held' WHERE id=$1::uuid", first)
        refused(await agree(quoted=replaced()), 409, "job_already_open")
        # A diagnosis saved again over the same lines is the same work, and so is any price that repeats one.
        refused(await agree(quoted=replaced(assessment_revision=2)), 409, "job_already_open")
        fresh = {"decision": accepted["decision"] | {"selected_line_ids": [str(uuid4())]}, "assessment_revision": 2}
        repeated = {"decision": accepted["decision"] | {
            "selected_line_ids": [str(line), *fresh["decision"]["selected_line_ids"]]}, "assessment_revision": 2}
        refused(await agree(quoted=replaced(**repeated)), 409, "job_already_open")
        assert (await agree(quoted=replaced(**fresh))).json()["created"] is True

        # An unpaid job that lapsed leaves the repair free to be agreed again.
        await owner.execute("""UPDATE l08_orders SET state='expired_released'
            WHERE organization_id=$1 AND id<>$2::uuid""", business, first)
        await owner.execute("""UPDATE l08_watches w SET status='available',source_id=NULL,source_kind=NULL
            FROM l08_orders o WHERE o.watch_id=w.id AND o.state='expired_released'""")
        assert (await agree(quoted=replaced(**fresh))).json()["created"] is True
    finally:
        await client.aclose()
        for value in app.state.allocation_clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()
