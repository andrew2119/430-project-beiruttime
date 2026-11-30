import json
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

pytest_plugins = ["bt_runtime.testing"]
MODULES = Path(__file__).resolve().parents[2]


class Catalog:
    """The catalog seller-listings read as the profile sees it over HTTP."""

    def __init__(self):
        self.status, self.calls, self.override = 200, [], None

    def __call__(self, request):
        self.calls.append(request)
        if self.status != 200:
            return httpx.Response(self.status, json={"code": "unavailable"})
        _, _, _, _, kind, seller, _ = request.url.path.split("/")
        body = {"seller_kind": kind, "seller_id": seller, "page": int(request.url.params["page"]), "page_size": 20,
                "total": 21, "items": [{"id": "watch-1", "title": "ساعة Submariner"}], "server_time": "2026-11-29T00:00:00+00:00"}
        body.update(self.override or {})
        return httpx.Response(200, json=body)


@pytest_asyncio.fixture
async def scenario(database_url):
    app = create_app(Settings(database_url=database_url, service_name="identity", modules_path=MODULES, service_auth_public_key=""))
    app.state.pool = await db.create_pool(database_url)
    catalog = Catalog()
    app.state.public_profile_catalog = DependencyClient("catalog.seller-listings.v1", "http://catalog.test", transport=httpx.MockTransport(catalog))
    people = {}
    async with app.state.pool.acquire() as tx:
        for name, account, application in [("private", "active", "approved"), ("pending", "active", "pending"),
                                           ("suspended", "suspended", "approved"), ("owner", "active", None)]:
            people[name] = uuid4()
            await tx.execute("INSERT INTO identity_accounts(id,email,display_name,password_hash,status) VALUES($1,$2,'Rami Haddad','test-password-hash',$3)",
                             people[name], f"{name}@example.test", account)
            if application:
                await tx.execute("INSERT INTO identity_private_applications(id,subject_id,revision,status,identity_name,contact,payout_reference)"
                                 " VALUES($1,$2,3,$3,'Rami Haddad','private@example.test','DEMO-test')", uuid4(), people[name], application)
        for name, kind, state, capabilities in [("dealer", "dealer", "active", ["sales"]), ("revoked", "dealer", "revoked", ["sales"]),
                                                ("brand", "brand", "active", ["sales"]), ("browsing", "dealer", "active", ["browse"])]:
            people[name] = uuid4()
            await tx.execute("INSERT INTO l02_businesses(id,legal_name,public_name,kind,capabilities,assurance_reference,state,revision,created_by)"
                             " VALUES($1,'Hamra Watches SAL','Hamra Watches',$2,$3,'assurance-1',$4,2,$5)",
                             people[name], kind, capabilities, state, people["owner"])
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client, people, catalog
    await app.state.public_profile_catalog.aclose()
    await app.state.pool.close()


@pytest.mark.asyncio
async def test_dealer_profile_shows_business_and_its_listings(scenario):
    client, people, catalog = scenario
    response = await client.get(f"/v1/public-profiles/{people['dealer']}?page=2")
    assert response.status_code == 200
    body = response.json()
    assert body["state"] == "ready" and body["revision"] == 2
    assert body["identity"]["name"] == "Hamra Watches" and body["identity"]["kind"] == "dealer"
    assert body["identity"]["verification"] == "dealer_business_verified"
    assert body["listings"]["state"] == "ready" and body["listings"]["total"] == 21 and body["listings"]["page"] == 2
    assert body["listings"]["items"] == [{"id": "watch-1", "title": "ساعة Submariner"}]
    assert catalog.calls[0].url.path == f"/v1/discovery/sellers/dealer/{people['dealer']}/listings"
    # No public source exists for these, so they are left out instead of shown as placeholders.
    for absent in ("sales", "reviews"):
        assert absent not in body
    for absent in ("city", "logo", "banner"):
        assert absent not in body["identity"]
    assert "Hamra Watches SAL" not in response.text


@pytest.mark.asyncio
async def test_private_seller_is_never_named(scenario):
    client, people, _ = scenario
    english = await client.get(f"/v1/public-profiles/{people['private']}")
    arabic = await client.get(f"/v1/public-profiles/{people['private']}", headers={"Accept-Language": "ar-LB,ar;q=0.9"})
    assert english.status_code == arabic.status_code == 200
    assert english.json()["identity"]["name"] == "Private seller"
    assert arabic.json()["identity"]["name"] == "بائع خاص"
    assert english.json()["identity"]["verification"] == "private_seller_approved"
    assert english.json()["revision"] == 3
    for response in (english, arabic):
        assert "Rami" not in response.text and "example.test" not in response.text and "DEMO" not in response.text


@pytest.mark.asyncio
async def test_sellers_not_cleared_for_visitors_get_one_denied_answer(scenario):
    client, people, catalog = scenario
    subjects = [people[name] for name in ("pending", "suspended", "owner", "revoked", "brand", "browsing")] + [uuid4(), "not-a-seller"]
    answers = []
    for subject in subjects:
        response = await client.get(f"/v1/public-profiles/{subject}")
        assert response.status_code == 403, subject
        body = response.json()
        assert body["state"] == "denied" and body["identity"] is None
        answers.append(json.dumps({key: value for key, value in body.items() if key not in ("subject_id", "operation_id")}, sort_keys=True))
    assert len(set(answers)) == 1
    assert catalog.calls == []


@pytest.mark.asyncio
async def test_listing_failure_keeps_the_profile_visible(scenario):
    client, people, catalog = scenario
    catalog.status = 503
    response = await client.get(f"/v1/public-profiles/{people['dealer']}")
    assert response.status_code == 200
    assert response.json()["identity"]["name"] == "Hamra Watches"
    assert response.json()["listings"]["state"] == "unavailable"
    catalog.status, catalog.override = 200, {"seller_id": str(uuid4())}
    response = await client.get(f"/v1/public-profiles/{people['dealer']}")
    assert response.json()["listings"]["state"] == "unavailable"
