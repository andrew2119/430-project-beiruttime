"""A seller who is not approved to publish is told so; that is not an outage."""
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.modules import discover
from fastapi import FastAPI


@pytest.mark.asyncio
@pytest.mark.parametrize("auction_status,expected", [(403, "not_permitted"), (503, "unavailable")])
async def test_a_refused_auction_read_is_not_an_outage(auction_status, expected):
    module = discover(Path(__file__).resolve().parent)[0]
    app = FastAPI()
    app.include_router(module.load("routes.py:router"))

    @app.middleware("http")
    async def request_id(request, call_next):
        request.state.request_id = "seller-workspace-denied"
        return await call_next(request)

    subject = str(uuid4())

    def remote(request):
        if request.url.host == "identity":
            return httpx.Response(200, json={
                "actor": {"subject_id": subject, "session_id": "unapproved", "organization_id": None},
                "roles": ["buyer"], "permissions": [], "organizations": [], "organization_grants": [],
            })
        if request.url.host == "auction":
            return httpx.Response(auction_status)
        return httpx.Response(200, json={"items": []})

    clients = {name: DependencyClient(name, f"http://{name}", transport=httpx.MockTransport(remote))
               for name in ("identity", "catalog", "orders", "auction")}
    app.state.seller_workspace_clients = clients
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://communications") as client:
            answer = await client.get("/v1/seller/workspace", headers={"Authorization": "Bearer signed-in"})
        assert answer.status_code == 200, answer.text
        assert answer.json()["bids"] == {"status": expected}
        assert answer.json()["sales"]["status"] == "available"
    finally:
        for client in clients.values():
            await client.aclose()
