"""Real Orders database: Pricing answers its commitment route with "committed", and Orders accepts it."""

from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from service_app.quote_commitments import relay_commitments


@pytest.mark.asyncio
async def test_committed_answer_from_pricing_confirms_a_fixed_price_reservation(database_url, monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    public = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode()
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", private)
    monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
    app = create_app(Settings(database_url=database_url, service_name="orders", service_auth_public_key=public))
    app.state.pool = await db.create_pool(database_url)
    now = datetime.now(timezone.utc)
    buyer, quote_id = str(uuid4()), str(uuid4())
    watch = {"watch_id": str(uuid4()), "listing_id": str(uuid4()), "seller_id": str(uuid4()),
             "organization_id": None, "listing_revision": 1, "sale_mode": "fixed", "is_demo": False}
    money = {"currency": "USD", "price_minor": 120000, "buyer_fee_minor": 3600, "seller_commission_minor": 6000,
             "seller_net_minor": 114000, "shipping_minor": 0, "tax_minor": 0, "payable_minor": 123600}
    reviewed = {"id": quote_id, "owner_id": buyer, "subject_id": watch["listing_id"], "subject_revision": 1,
                "source": "listing", "source_verified": True, "purpose": "purchase", "revision": 1,
                "reviewed_at": (now - timedelta(minutes=1)).isoformat(),
                "expires_at": (now + timedelta(minutes=14)).isoformat(), **money}
    committed = []

    def upstream(request):
        path = request.url.path
        if request.url.host == "identity":
            return httpx.Response(200, json={
                "actor": {"subject_id": buyer, "session_id": "test", "organization_id": None},
                "roles": ["buyer"], "permissions": [], "organizations": [], "organization_grants": []})
        if request.url.host == "catalog":
            return httpx.Response(200, json={
                "id": watch["listing_id"], "physical_watch_id": watch["watch_id"], "revision": 1,
                "status": "published", "seller_type": "private"})
        if path == f"/v1/quotes/{quote_id}":
            return httpx.Response(200, json=reviewed)
        if path == f"/internal/v3/quotes/{quote_id}/commit":
            committed.append(now.isoformat())
            # Pricing's commitment route answers exactly these three fields.
            return httpx.Response(200, json={"status": "committed", "quote_id": quote_id, "expires_at": None})
        if path == f"/internal/v3/quotes/{quote_id}/validation" and committed:
            return httpx.Response(200, json={
                "quote_id": quote_id, "quote_revision": 1, "buyer_id": buyer, "source_id": watch["listing_id"],
                "source_revision": 1, "kind": "purchase", "listing_id": watch["listing_id"], "listing_revision": 1,
                "currency": "USD", "total_minor": 123600, "expires_at": None, "accepted_at": committed[0],
                "schedule_id": "usd-v2", "policy_revision": 2, "rounding": "half_up", "status": "valid",
                "economics": "committed", "execution_authority": "not_granted"})
        return httpx.Response(404)

    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(upstream))
        for name in ("identity", "pricing", "catalog", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")
    try:
        token = jwt.encode(
            {"sub": "catalog", "iss": "beirut-time-identity", "aud": "orders", "type": "service",
             "iat": now, "exp": now + timedelta(minutes=5)}, private, algorithm="RS256")
        registered = await client.post(
            "/internal/v1/watches/register", json=watch,
            headers={"Authorization": "Bearer " + token, "Idempotency-Key": str(uuid4())})
        assert registered.json()["status"] == "succeeded", registered.text
        reserved = await client.post(
            "/v1/exact-reservations",
            json={"watch_id": watch["watch_id"], "quote_id": quote_id, "expected_revision": 1},
            headers={"Authorization": "Bearer " + buyer, "Idempotency-Key": str(uuid4())})
        assert reserved.json()["status"] == "succeeded", reserved.text
        order_id = UUID(reserved.json()["resource_id"])
        state = ("SELECT state,last_error,acknowledged_at IS NOT NULL AS acknowledged"
                 " FROM l13_quote_commitments WHERE order_id=$1")
        assert dict(await app.state.pool.fetchrow(state, order_id)) == {
            "state": "pending", "last_error": None, "acknowledged": False}

        assert await relay_commitments(app.state.pool, app.state.allocation_clients["pricing"]) == 1

        assert dict(await app.state.pool.fetchrow(state, order_id)) == {
            "state": "acknowledged", "last_error": None, "acknowledged": True}
        assert await app.state.pool.fetchval(
            "SELECT count(*) FROM l08_audit WHERE resource_id=$1 AND action='pricing-commitment-acknowledged'",
            order_id) == 1
    finally:
        await client.aclose()
        for dependency in app.state.allocation_clients.values():
            await dependency.aclose()
        await app.state.pool.close()
