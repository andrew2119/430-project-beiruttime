"""Real Orders database: an auction release frees only the empty fence of that same auction."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import jwt
import pytest
import pytest_asyncio
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

pytest_plugins = ["bt_runtime.testing"]

MODULES = Path(__file__).resolve().parents[3]
ISSUER = "beirut-time-identity"


@pytest_asyncio.fixture
async def orders(database_url, monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    public = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode()
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", private)
    monkeypatch.setenv("BT_AUTH_ISSUER", ISSUER)
    monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
    app = create_app(
        Settings(database_url=database_url, service_name="orders", service_auth_public_key=public, modules_path=MODULES)
    )
    app.state.pool = await db.create_pool(database_url)

    def service(name):
        now = datetime.now(timezone.utc)
        claims = {"sub": name, "type": "service", "iss": ISSUER, "aud": "orders", "iat": now,
                  "exp": now + timedelta(minutes=5)}
        return {"Authorization": "Bearer " + jwt.encode(claims, private, algorithm="RS256")}

    async def stock():
        watch = {"watch_id": str(uuid4()), "listing_id": str(uuid4()), "seller_id": str(uuid4()),
                 "listing_revision": 1, "sale_mode": "auction", "organization_id": None}
        result = await client.post("/internal/v1/watches/register", json=watch,
                                   headers={**service("catalog"), "Idempotency-Key": str(uuid4())})
        assert result.status_code == 200, result.text
        return watch

    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")
    try:
        yield client, service, stock
    finally:
        await client.aclose()
        await app.state.pool.close()


async def execute(c, service, watch, kind, source, revision, key, caller="auction"):
    body = {"operation_key": key, "watch_id": watch["watch_id"], "listing_id": watch["listing_id"],
            "listing_revision": 1, "expected_revision": revision, "source_id": str(source), "kind": kind,
            "reason": "Synthetic auction release proof"}
    return await c.post("/internal/v2/commitments", json=body, headers={**service(caller), "Idempotency-Key": key})


async def current(c, service, watch):
    response = await c.get("/internal/v2/watches/" + watch["watch_id"], headers=service("auction"))
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.asyncio
async def test_auction_release_frees_only_the_empty_fence_of_that_auction(orders):
    c, service, stock = orders
    watch = await stock()
    auction = uuid4()
    opened = await execute(c, service, watch, "auction_open", auction, 1, "open")
    assert opened.json()["status"] == "succeeded", opened.text
    other = await execute(c, service, watch, "auction_release", uuid4(), 2, "other")
    assert other.json()["code"] == "watch_committed", other.text
    catalog = await execute(c, service, watch, "auction_release", auction, 2, "catalog", "catalog")
    assert catalog.status_code == 403, catalog.text
    released = await execute(c, service, watch, "auction_release", auction, 2, "free")
    assert released.json()["status"] == "succeeded", released.text
    assert released.json()["watch"]["status"] == "available"
    assert released.json()["watch"]["source_id"] is None
    assert released.json()["watch"]["revision"] == 3
    again = await execute(c, service, watch, "auction_release", auction, 2, "free")
    assert again.json() == released.json()
    assert (await current(c, service, watch))["status"] == "available"
    reopened = await execute(c, service, watch, "auction_open", uuid4(), 3, "reopen")
    assert reopened.json()["status"] == "succeeded", reopened.text


@pytest.mark.asyncio
async def test_auction_release_never_frees_a_watch_with_a_committed_bid(orders):
    c, service, stock = orders
    watch = await stock()
    auction = uuid4()
    await execute(c, service, watch, "auction_open", auction, 1, "open")
    bid = await execute(c, service, watch, "first_bid", auction, 2, "bid")
    assert bid.json()["watch"]["auction_committed"] is True, bid.text
    released = await execute(c, service, watch, "auction_release", auction, 3, "free")
    assert released.json()["code"] == "watch_committed", released.text
    state = await current(c, service, watch)
    assert state["status"] == "fenced" and state["auction_committed"] is True
