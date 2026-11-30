"""A business reads its own reservations with the capability Identity grants its staff."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
import jwt
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings


@pytest_asyncio.fixture
async def shop(database_url):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    public = (
        key.public_key()
        .public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        .decode()
    )
    app = create_app(Settings(database_url=database_url, service_name="orders", service_auth_public_key=public))
    app.state.pool = await db.create_pool(database_url)
    people, quotes = {}, {}

    def upstream(request):
        if request.url.host == "identity":
            person = people.get(request.headers.get("Authorization", "").removeprefix("Bearer "))
            if person is None:
                return httpx.Response(401)
            # Identity selects only a business the account currently holds.
            selected = request.url.params.get("organization_id")
            if selected and selected not in person["organizations"]:
                return httpx.Response(403)
            return httpx.Response(200, json={**person, "actor": {**person["actor"], "organization_id": selected}})
        if request.url.host == "pricing":
            quote = quotes.get(request.url.path.split("/")[4])
            return httpx.Response(200, json=quote) if quote else httpx.Response(404)
        return httpx.Response(404)

    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(upstream))
        for name in ("identity", "pricing", "catalog", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")

    def person(permissions=(), business=None, roles=None):
        identity = str(uuid4())
        grants = []
        if business:
            grants.append({"organization_id": str(business), "roles": ["dealer"], "permissions": list(permissions)})
        people[identity] = {
            "actor": {"subject_id": identity, "session_id": "test", "organization_id": None},
            "roles": roles or (["buyer", "dealer"] if business else ["buyer"]),
            "permissions": [],
            "organizations": [str(business)] if business else [],
            "organization_grants": grants,
        }
        return identity, {"Authorization": "Bearer " + identity}

    def service_token(subject):
        now = datetime.now(timezone.utc)
        return jwt.encode(
            {
                "sub": subject,
                "iss": "beirut-time-identity",
                "aud": "orders",
                "type": "service",
                "iat": now,
                "exp": now + timedelta(minutes=5),
            },
            private,
            algorithm="RS256",
        )

    client.service_token = service_token

    async def reservation(business):
        now = datetime.now(timezone.utc)
        catalog = service_token("catalog")
        watch = {
            "watch_id": str(uuid4()),
            "listing_id": str(uuid4()),
            "seller_id": str(uuid4()),
            "organization_id": str(business),
            "listing_revision": 1,
            "sale_mode": "fixed",
            "is_demo": False,
        }
        registered = await client.post(
            "/internal/v1/watches/register",
            json=watch,
            headers={"Authorization": "Bearer " + catalog, "Idempotency-Key": str(uuid4())},
        )
        assert registered.json()["status"] == "succeeded", registered.text
        buyer, headers = person()
        quote_id = str(uuid4())
        quotes[quote_id] = {
            "quote_id": quote_id,
            "buyer_id": buyer,
            "listing_id": watch["listing_id"],
            "listing_revision": 1,
            "currency": "USD",
            "total_minor": 125000,
            "status": "valid",
            "expires_at": (now + timedelta(minutes=15)).isoformat(),
        }
        reserved = await client.post(
            "/v1/reservations",
            json={"watch_id": watch["watch_id"], "quote_id": quote_id, "expected_revision": 1},
            headers={**headers, "Idempotency-Key": str(uuid4())},
        )
        assert reserved.json()["status"] == "succeeded", reserved.text
        return reserved.json()["resource_id"], headers

    yield client, person, reservation
    await client.aclose()
    for dependency in app.state.allocation_clients.values():
        await dependency.aclose()
    await app.state.pool.close()


def reads(order_id):
    return "/v1/orders", "/v1/orders/" + order_id


@pytest.mark.asyncio
async def test_staff_with_business_records_read_their_own_shops_reservations(shop):
    client, person, reservation = shop
    business = uuid4()
    order_id, buyer = await reservation(business)
    _, staff = person(["business.records.read"], business)
    selected = {"organization_id": str(business)}

    for path in reads(order_id):
        answer = await client.get(path, params=selected, headers=staff)
        assert answer.status_code == 200, (path, answer.text)
    listed = (await client.get("/v1/orders", params=selected, headers=staff)).json()["items"]
    assert [(item["id"], item["state"]) for item in listed] == [(order_id, "awaiting_notification")]
    for kind, expected in (("sale", [order_id]), ("service_job", [])):
        only = (await client.get("/v1/orders", params={**selected, "order_kind": kind}, headers=staff)).json()["items"]
        assert [item["id"] for item in only] == expected
    seen = (await client.get("/v1/orders/" + order_id, params=selected, headers=staff)).json()
    assert seen["order"]["id"] == order_id
    assert ("reserve", "Fixed-price reservation") in [(entry["action"], entry["reason"]) for entry in seen["history"]]
    assert all(set(entry) == {"action", "reason", "revision", "occurred_at"} for entry in seen["history"])
    # The shop reads exactly what the buyer of this order reads.
    assert seen == (await client.get("/v1/orders/" + order_id, headers=buyer)).json()

    # Reading is not managing: the hold and the arrival record keep their own permissions.
    before = (await client.get("/v1/orders/" + order_id, params=selected, headers=staff)).json()
    hold = await client.post(
        "/v1/orders/" + order_id + "/transitions",
        params=selected,
        json={"state": "payment_unknown", "expected_revision": 1, "reason": "Check"},
        headers={**staff, "Idempotency-Key": str(uuid4())},
    )
    assert hold.status_code == 403
    arrival = await client.post(
        "/v1/orders/" + order_id + "/intake",
        params=selected,
        json={
            "expected_revision": 1,
            "actual_watch": "Watch on the bench",
            "accessories": [],
            "location": "Shop counter",
            "condition": "Unworn",
            "occurred_at": (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(),
            "reason": "Arrival check",
        },
        headers={**staff, "Idempotency-Key": str(uuid4())},
    )
    assert arrival.status_code == 403, arrival.text
    assert (await client.get("/v1/orders/" + order_id + "/intake", params=selected, headers=staff)).status_code == 403
    assert (await client.get("/v1/orders/" + order_id, params=selected, headers=staff)).json() == before


@pytest.mark.asyncio
async def test_business_reservations_stay_closed_without_the_selected_shops_read(shop):
    client, person, reservation = shop
    business, other = uuid4(), uuid4()
    order_id, _ = await reservation(business)
    selected = {"organization_id": str(business)}

    _, workshop = person(["business.stock.write", "business.jobs.write"], business)
    for path in reads(order_id):
        assert (await client.get(path, params=selected, headers=workshop)).status_code == 403, path

    _, neighbour = person(["business.records.read"], other)
    for path in reads(order_id):
        assert (await client.get(path, params=selected, headers=neighbour)).status_code == 403, path
    own = {"organization_id": str(other)}
    assert (await client.get("/v1/orders", params=own, headers=neighbour)).json()["items"] == []
    for path in reads(order_id)[1:]:
        assert (await client.get(path, params=own, headers=neighbour)).status_code == 403, path

    # Without a selected business the same staff member sees only personal reservations.
    _, staff = person(["business.records.read"], business)
    assert (await client.get("/v1/orders", headers=staff)).json()["items"] == []
    for path in reads(order_id)[1:]:
        assert (await client.get(path, headers=staff)).status_code == 403, path


@pytest.mark.asyncio
async def test_explicit_orders_read_grant_still_reads(shop):
    client, person, reservation = shop
    business = uuid4()
    order_id, _ = await reservation(business)
    _, staff = person(["orders.read"], business)
    for path in reads(order_id):
        answer = await client.get(path, params={"organization_id": str(business)}, headers=staff)
        assert answer.status_code == 200, (path, answer.text)
