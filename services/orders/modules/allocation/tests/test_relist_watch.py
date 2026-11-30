"""Real Orders database: a paused watch is held, and only a withdrawn watch can be listed again."""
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

MODULES = Path(__file__).resolve().parents[2]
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
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")

    def authorization():
        now = datetime.now(timezone.utc)
        claims = {"sub": "catalog", "type": "service", "iss": ISSUER, "aud": "orders", "iat": now,
                  "exp": now + timedelta(minutes=5)}
        return "Bearer " + jwt.encode(claims, private, algorithm="RS256")

    async def post(path, body, key=None):
        headers = {"Authorization": authorization(), "Idempotency-Key": key or body["operation_key"]}
        response = await client.post(path, json=body, headers=headers)
        assert response.status_code == 200, response.text
        return response.json()

    async def watch(identifier):
        response = await client.get(f"/internal/v2/watches/{identifier}",
                                    headers={"Authorization": authorization()})
        assert response.status_code == 200, response.text
        return response.json()

    post.watch = watch

    try:
        yield post
    finally:
        await client.aclose()
        await app.state.pool.close()


def listing():
    return {"watch_id": str(uuid4()), "listing_id": str(uuid4()), "seller_id": str(uuid4()),
            "listing_revision": 2, "sale_mode": "fixed", "organization_id": None}


async def register(post, watch):
    return await post("/internal/v1/watches/register", watch, str(uuid4()))


async def commit(post, watch, kind, source, revision, key):
    return await post("/internal/v2/commitments", {
        "operation_key": key, "watch_id": watch["watch_id"], "listing_id": watch["listing_id"],
        "listing_revision": watch["listing_revision"], "expected_revision": revision,
        "source_id": str(source), "kind": kind, "reason": "Synthetic listing management proof"})


@pytest.mark.asyncio
async def test_a_paused_watch_is_held_until_the_same_pause_finishes_at_the_next_revision(orders):
    watch, source = listing(), uuid4()
    await register(orders, watch)
    paused = await commit(orders, watch, "edit", source, 1, "pause-1")
    assert paused["watch"]["status"] == "editing"
    # Held: neither a withdrawal nor another registration can take it.
    assert (await commit(orders, watch, "withdraw", uuid4(), 2, "take"))["status"] == "denied"
    assert (await register(orders, {**watch, "listing_revision": 3}))["code"] == "watch_already_registered"
    resumed = await orders(f"/internal/v2/watches/{watch['watch_id']}/edit-complete",
                           {"operation_key": "resume-1", "source_id": str(source), "listing_revision": 3})
    assert resumed["watch"]["status"] == "available"
    assert resumed["watch"]["listing_revision"] == 3


@pytest.mark.asyncio
async def test_only_a_withdrawn_watch_of_the_same_listing_is_listed_again(orders):
    watch = listing()
    await register(orders, watch)
    relisted = {**watch, "listing_revision": 5}
    # Still on sale: a later revision does not register over it.
    assert (await register(orders, relisted))["code"] == "watch_already_registered"
    await commit(orders, watch, "withdraw", uuid4(), 1, "withdraw-1")
    for changed in ({"seller_id": str(uuid4())}, {"listing_id": str(uuid4())}, {"listing_revision": 1},
                    {"sale_mode": "auction"}):
        assert (await register(orders, {**relisted, **changed}))["status"] == "denied", changed
    result = await register(orders, relisted)
    assert result["status"] == "succeeded", result
    held = await orders.watch(watch["watch_id"])
    assert (held["status"], held["listing_revision"], held["source_id"]) == ("available", 5, None)
    # And it can be withdrawn again from its new revision.
    again = await commit(orders, relisted, "withdraw", uuid4(), held["revision"], "withdraw-2")
    assert again["watch"]["status"] == "withdrawn"
