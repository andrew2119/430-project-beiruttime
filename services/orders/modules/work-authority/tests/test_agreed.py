"""A customer's agreement to a repair price opens one job, made on an isolated Orders database."""
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

ROWS = ("l08_watches", "l08_orders", "l13_job_bindings", "l13_payment_notices", "l08_audit", "outbox")


@pytest.mark.asyncio
async def test_an_agreed_price_opens_one_job(database_access, monkeypatch):
    monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
    app = create_app(Settings(database_url=database_access.runtime_url, service_name="orders"))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    buyer, other, author, business, quote_id, case, assessment, line = (uuid4() for _ in range(8))
    quote = {
        "id": str(quote_id), "revision": 1, "kind": "repair", "currency": "USD", "buyer_id": str(buyer),
        "organization_id": str(business), "author_id": str(author), "source_id": str(case), "source_revision": 2,
        "assessment_id": str(assessment), "assessment_revision": 1, "policy": {"revision": 2}, "state": "issued",
        "decision": None,
    }
    accepted = {"state": "accepted", "decision": {
        "state": "accepted", "selected_line_ids": [str(line)],
        "amounts": {"payable_minor": 20000, "seller_commission_minor": 1000, "seller_net_minor": 19000},
    }}
    shop = {"id": str(business), "kind": "dealer", "capabilities": ["sales", "servicing"], "state": "active",
            "sample": True}
    pricing_status = [200]

    def peers(request):
        signed_in = {"Bearer buyer": buyer, "Bearer other": other}.get(request.headers.get("Authorization"))
        path = request.url.path
        if signed_in is None:
            return httpx.Response(401)
        if path == "/internal/v1/principal":
            organization = request.url.params.get("organization_id")
            return httpx.Response(200, json={
                "actor": {"subject_id": str(signed_in), "session_id": "proof", "organization_id": organization},
                "roles": ["buyer"], "permissions": [], "organizations": [], "organization_grants": [],
            })
        if path == f"/v1/businesses/{business}":
            return httpx.Response(200, json=shop)
        if path == f"/v1/repair-quotes/{quote_id}":
            return httpx.Response(pricing_status[0], json=quote)
        return httpx.Response(404)

    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(peers))
        for name in ("identity", "catalog", "pricing", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")

    async def agree(who="buyer", **params):
        return await client.post("/v1/work-authority/jobs/from-quote", json={"quote_id": str(quote_id)},
                                 params=params, headers={"Authorization": "Bearer " + who})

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
        made = await counts()
        assert made["l13_job_bindings"] == before["l13_job_bindings"] + 1
        assert made["l13_payment_notices"] == before["l13_payment_notices"] + 1

        again = await agree()
        assert again.json() == opened.json() | {"created": False}
        assert await counts() == made
    finally:
        await client.aclose()
        for value in app.state.allocation_clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()
