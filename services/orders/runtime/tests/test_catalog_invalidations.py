import json
from contextlib import AsyncExitStack
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import jwt
import pytest
from bt_bulkheads import DependencyClient
from bt_contracts.catalog.listings.invalidations import INVALIDATION_PATH
from bt_events import OutboxRelay
from bt_runtime import testing
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat, PublicFormat

import service_app
from service_app.bootstrap import create_app
from service_app.orders_dependencies import CommunicationsClient, delivery_headers

catalog_database = testing.database_access


@pytest.mark.parametrize("catalog_database", ["core-only"], indirect=True)
async def test_pending_orders_events_reach_catalog_after_current_authority_check(
    database_url, catalog_database, monkeypatch,
):
    services = Path(__file__).resolve().parents[3]
    catalog_root = services / "catalog"
    if not catalog_root.is_dir():
        pytest.skip("Catalog source is required for the composed receiver proof")
    monkeypatch.syspath_prepend(str(catalog_root))
    monkeypatch.setattr(service_app, "__path__", [*service_app.__path__, str(catalog_root / "runtime/service_app")])
    from service_app.app import create_app as create_catalog

    signing = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv(
        "BT_SERVICE_AUTH_PRIVATE_KEY",
        signing.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()).decode(),
    )
    issuer = "beirut-time-identity"
    monkeypatch.setenv("BT_AUTH_ISSUER", issuer)
    public = signing.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo).decode()

    def settings(name, url):
        return Settings(
            service_name=name, database_url=url, service_auth_public_key=public, auth_issuer=issuer,
            modules_path=services / name / "modules",
        )

    orders = create_app(settings("orders", database_url))
    await db.migrate(catalog_database.owner_url, catalog_root / "modules")
    catalog = create_catalog(settings("catalog", catalog_database.runtime_url))
    watch, listing, buyer, seller, quote = (str(uuid4()) for _ in range(5))
    now = datetime.now(timezone.utc)

    def auth(subject, audience="orders"):
        token = jwt.encode(
            {"iss": issuer, "sub": subject, "aud": audience, "type": "service",
             "iat": now, "exp": now + timedelta(minutes=5)},
            signing, algorithm="RS256",
        )
        return {"Authorization": "Bearer " + token}

    def identity(request):
        assert request.url.path == "/internal/v1/principal"
        assert request.headers["Authorization"] == "Bearer test-buyer"
        return httpx.Response(200, json={
            "actor": {"subject_id": buyer, "session_id": "test-session"}, "roles": ["buyer"],
        })

    def pricing(request):
        assert request.url.path == f"/internal/v1/quotes/{quote}/validation"
        return httpx.Response(200, json={
            "quote_id": quote, "buyer_id": buyer, "listing_id": listing, "listing_revision": 1,
            "currency": "USD", "total_minor": 125000, "status": "valid",
            "expires_at": (now + timedelta(minutes=5)).isoformat(),
        })

    reads, deliveries, notices = [], [], []
    wrong_order = True

    async def read_orders(request):
        response = await orders_transport.handle_async_request(request)
        path = request.url.path
        reads.append((path, response.status_code))
        if path.startswith("/internal/") and wrong_order:
            await response.aread()
            return httpx.Response(200, json=response.json() | {"order_id": str(uuid4())})
        return response

    async def receive_catalog(request):
        response = await catalog_transport.handle_async_request(request)
        event_id = json.loads(request.content)["id"]
        deliveries.append((request.url.path, event_id, response.status_code))
        return response

    def receive_notice(request):
        claims = jwt.decode(
            request.headers["Authorization"].removeprefix("Bearer "), public,
            algorithms=["RS256"], audience="communications", issuer=issuer,
        )
        assert (claims["sub"], claims["type"]) == ("orders", "service")
        notices.append(request.url.path)
        return httpx.Response(200)

    orders_transport = httpx.ASGITransport(app=orders)
    catalog_transport = httpx.ASGITransport(app=catalog)
    dependencies = {
        name: (CommunicationsClient if name == "communications" else DependencyClient)(
            name, f"http://{name}", transport=httpx.MockTransport(handler),
        )
        for name, handler in {
            "catalog": receive_catalog, "communications": receive_notice, "identity": identity, "pricing": pricing,
        }.items()
    }
    order_reader = DependencyClient("orders", "http://orders", transport=httpx.MockTransport(read_orders))
    orders.state.allocation_clients = dependencies
    catalog.state.catalog_clients = {"orders": order_reader}
    allocation = next(module for module in orders.state.modules if module.id == "L08.allocation")

    async with AsyncExitStack() as stack:
        for client in [*dependencies.values(), order_reader]:
            stack.push_async_callback(client.aclose)
        client = await stack.enter_async_context(httpx.AsyncClient(transport=orders_transport, base_url="http://orders"))
        catalog_client = await stack.enter_async_context(
            httpx.AsyncClient(transport=catalog_transport, base_url="http://catalog"),
        )
        for app in (orders, catalog):
            app.state.pool = await db.create_pool(app.state.settings.database_url)
            stack.push_async_callback(app.state.pool.close)

        response = await client.post("/internal/v1/watches/register", headers={
            **auth("catalog"), "Idempotency-Key": "test-register",
        }, json={
            "watch_id": watch, "listing_id": listing, "seller_id": seller, "listing_revision": 1,
            "sale_mode": "fixed",
        })
        assert response.status_code == 200 and response.json()["status"] == "succeeded", response.text
        response = await client.post("/v1/reservations", headers={
            "Authorization": "Bearer test-buyer", "Idempotency-Key": "test-reserve",
        }, json={"watch_id": watch, "quote_id": quote, "expected_revision": 1})
        assert response.status_code == 200 and response.json()["status"] == "succeeded", response.text
        order = response.json()["resource_id"]
        watch_path = f"/v1/watches/{watch}/availability"
        order_path = f"/internal/v1/listing-invalidations/orders/{order}"
        response = await client.get(order_path, headers=auth("catalog"))
        assert response.json() == {"order_id": order, "watch_id": watch, "listing_id": listing, "revision": 1}
        assert (await client.get(order_path, headers=auth("identity"))).status_code == 403
        assert (await client.get(order_path, headers=auth("catalog", "catalog"))).status_code == 401
        assert (await client.get(order_path.replace(order, str(uuid4())), headers=auth("catalog"))).status_code == 404

        outbox, inbox = orders.state.pool, catalog.state.pool
        envelopes = await outbox.fetch(
            "SELECT envelope FROM outbox WHERE destination='catalog'",
        )
        events = {event["type"]: event for event in (json.loads(row["envelope"]) for row in envelopes)}
        registered = events["orders.watch-registered.v1"]
        reserved = events["orders.reserved.v1"]

        legacy = OutboxRelay(outbox, {"catalog": dependencies["catalog"]}, headers=delivery_headers)
        assert await legacy.tick() == 0
        assert sorted(deliveries) == sorted(
            ("/internal/v1/events", event["id"], 403) for event in (registered, reserved)
        )
        assert reads == []
        assert await inbox.fetchval("SELECT count(*) FROM inbox") == 0
        assert await outbox.fetchval("SELECT count(*) FROM outbox WHERE delivered_at IS NOT NULL") == 0

        # Make the backoff due without modifying the envelope, destination or acknowledgement.
        await outbox.execute("UPDATE outbox SET available_at=now() WHERE destination='catalog'")
        relay = allocation.load("workers.py:allocation_relay")(orders, dependencies)
        assert await relay.tick() == 5
        assert sorted(notices) == ["/internal/v1/inbox/events"] * 3 + ["/internal/v3/payment-events"]
        assert sorted(deliveries[2:]) == sorted([
            (INVALIDATION_PATH, registered["id"], 200), (INVALIDATION_PATH, reserved["id"], 503),
        ])
        assert sorted(reads) == sorted([(watch_path, 200), (order_path, 200)])
        assert await inbox.fetchval("SELECT count(*) FROM inbox") == 1
        assert await inbox.fetchval("SELECT count(*) FROM catalog_listing_invalidation_revisions") == 1
        assert await outbox.fetchval("SELECT count(*) FROM outbox WHERE delivered_at IS NULL") == 1

        wrong_order = False
        await outbox.execute("UPDATE outbox SET available_at=now() WHERE delivered_at IS NULL")
        assert await relay.tick() == 1
        assert deliveries[-1] == (INVALIDATION_PATH, reserved["id"], 200)
        assert reads[-1] == (order_path, 200)
        assert await relay.tick() == 0
        rows = await outbox.fetch("SELECT event_id::text, attempts, delivered_at FROM outbox WHERE destination='catalog'")
        assert {row["event_id"]: row["attempts"] for row in rows if row["delivered_at"]} == {
            registered["id"]: 2, reserved["id"]: 3,
        }

        read_count = len(reads)
        for event in (registered, reserved):
            response = await catalog_client.post(INVALIDATION_PATH, json=event, headers=delivery_headers("catalog"))
            assert response.status_code == 200 and response.json() == {"accepted": False}
        assert len(reads) == read_count
        assert {tuple(row) for row in await inbox.fetch("SELECT event_id::text, source, consumer FROM inbox")} == {
            (event["id"], "orders", "catalog.listing-invalidations.v1") for event in (registered, reserved)
        }
        assert {tuple(row) for row in await inbox.fetch(
            "SELECT source, revision_stream, resource_key, revision FROM catalog_listing_invalidation_revisions",
        )} == {("orders", "watch", watch, 2), ("orders", "order", order, 1)}
