"""Identity producers and the shared outbox relay against scoped local receivers."""

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

import httpx
import jwt
import pytest
from bt_bulkheads import DependencyClient
from bt_contracts.catalog.listings.invalidations import (
    BUSINESS_ONBOARDED,
    INVALIDATION_PATH,
    MEMBERSHIP,
    PRIVATE_SELLER,
    BusinessOnboarded,
    CurrentMembership,
    CurrentPrivateReview,
    Membership,
    PrivateSellerReviewed,
)
from bt_contracts_core.models import EventEnvelope
from bt_events import OutboxRelay
from bt_runtime.app.db import create_pool
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat, PublicFormat
import service_app
from service_app.main import create_app

RUNTIME = Path(service_app.__file__).resolve().parent.parent
MODULES = RUNTIME / "modules" if (RUNTIME / "modules").is_dir() else RUNTIME.parent / "modules"
ASSIGNED = "identity.private-review-assigned.v1"
COMMUNICATIONS_PATH = "/internal/v1/inbox/private-review/events"
SCOPED = "/internal/v1/listing-invalidations"


@pytest.fixture
def signing():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def token(signing, settings, audience, subject, kind="service", **claims):
    now = datetime.now(timezone.utc)
    return {"Authorization": "Bearer " + jwt.encode(
        dict(iss=settings.auth_issuer, aud=audience, sub=str(subject), type=kind,
             iat=now, exp=now + timedelta(minutes=1), **claims),
        signing, algorithm="RS256",
    )}


def public_key(signing):
    return signing.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo).decode()


async def tick_worker(app, monkeypatch):
    worker = next(module for module in app.state.modules if module.id == "L02.private-review")
    stop = asyncio.Event()
    tick = OutboxRelay.tick

    async def once(relay):
        result = await tick(relay)
        stop.set()
        return result

    with monkeypatch.context() as patch:
        patch.setattr(OutboxRelay, "tick", once)
        await asyncio.wait_for(worker.load("workers.py:run")(app, stop), timeout=10)


@pytest.mark.asyncio
async def test_worker_routes_and_signs_catalog_and_communications(monkeypatch, signing):
    settings = Settings(service_name="identity", modules_path=MODULES)
    app = create_app(settings)
    destinations = {"catalog": MEMBERSHIP, "communications-private-review": ASSIGNED}
    rows = [
        dict(id=uuid4(), destination=destination, attempts=1, envelope=EventEnvelope(
            source="identity", type=kind, subject=str(uuid4()), request_id="test-delivery", data={},
        ).model_dump_json())
        for destination, kind in destinations.items()
    ]
    calls = []

    @asynccontextmanager
    async def transaction():
        yield tx

    async def claim(sql, batch_size, lease, seconds, requested):
        assert "attempts=attempts+1" in sql
        return [row for row in rows if row["destination"] in requested]

    complete = AsyncMock(return_value="UPDATE 1")
    tx = SimpleNamespace(transaction=transaction, fetch=AsyncMock(side_effect=claim), execute=complete)
    app.state.pool = SimpleNamespace(acquire=transaction)

    async def request(client, method, path, **kwargs):
        calls.append((client.dependency, method, path, kwargs))
        return httpx.Response(503 if client.dependency == "catalog" else 204)

    monkeypatch.setattr(DependencyClient, "request", request)
    monkeypatch.delenv("BT_EVENT_PRIVATE_KEY", raising=False)
    stop = SimpleNamespace(wait=AsyncMock(), is_set=Mock(side_effect=[False, True]))
    worker = next(module for module in app.state.modules if module.id == "L02.private-review")
    await worker.load("workers.py:run")(app, stop)
    stop.wait.assert_awaited_once()
    tx.fetch.assert_not_awaited()
    assert calls == []

    monkeypatch.setenv("BT_EVENT_PRIVATE_KEY", signing.private_bytes(
        Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()
    ).decode())
    await tick_worker(app, monkeypatch)
    assert {(destination, method, path) for destination, method, path, _ in calls} == {
        ("catalog", "POST", INVALIDATION_PATH),
        ("communications", "POST", COMMUNICATIONS_PATH),
    }
    for destination, _, _, options in calls:
        claims = jwt.decode(options["headers"]["Authorization"].split()[1], signing.public_key(),
                            algorithms=["RS256"], issuer=settings.auth_issuer, audience=destination)
        assert (claims["aud"], claims["sub"], claims["type"]) == (destination, "identity", "service")
    updates = {call.args[1]: call.args[0] for call in complete.await_args_list}
    assert "SET available_at=" in updates[rows[0]["id"]]
    assert "SET delivered_at=" in updates[rows[1]["id"]]


@pytest.mark.asyncio
@pytest.mark.parametrize("read", ["membership", "review"])
async def test_authority_requires_catalog_service_and_exact_binding(signing, read):
    subject, resource, application = [uuid4() for _ in range(3)]
    if read == "membership":
        path = f"{SCOPED}/businesses/{resource}/members/{subject}"
        binding = (resource, subject)
        row = dict(business_id=resource, subject_id=subject, revision=2)
    else:
        path = f"{SCOPED}/subjects/{subject}/reviews/{resource}"
        binding = (subject, resource)
        row = dict(subject_id=subject, review_id=resource, application_id=application,
                   revision=2, application_revision=3)

    settings = Settings(service_name="identity", modules_path=MODULES, service_auth_public_key=public_key(signing))
    app = create_app(settings)

    @asynccontextmanager
    async def acquire():
        yield SimpleNamespace(fetchrow=fetchrow)

    async def fetch(sql, *args):
        return row if args == binding else None

    fetchrow = AsyncMock(side_effect=fetch)
    app.state.pool = SimpleNamespace(acquire=acquire)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get(path)).status_code == 401
        for audience, caller, kind, status in (
            ("catalog", "catalog", "service", 401),
            ("identity", "communications", "service", 403),
            ("identity", "catalog", "access", 403),
        ):
            headers = token(signing, settings, audience, caller, kind)
            assert (await client.get(path, headers=headers)).status_code == status
        fetchrow.assert_not_awaited()
        headers = token(signing, settings, "identity", "catalog")
        assert (await client.get(path.replace(str(subject), str(uuid4())), headers=headers)).status_code == 404
        response = await client.get(path, headers=headers)
        assert response.status_code == 200
        assert response.json() == {key: str(value) if isinstance(value, UUID) else value for key, value in row.items()}


@pytest.mark.asyncio
async def test_producers_deliver_only_after_current_authority_checks(database_url, monkeypatch, signing):
    public = public_key(signing)
    settings = Settings(service_name="identity", modules_path=MODULES, database_url=database_url,
                        auth_public_key=public, service_auth_public_key=public)
    app = create_app(settings)
    app.state.pool = pool = await create_pool(database_url)
    operator, subject, session, application = [uuid4() for _ in range(4)]
    try:
        async with pool.acquire() as tx:
            for account, email in ((operator, "operator@example.test"), (subject, "seller@example.test")):
                await tx.execute(
                    "INSERT INTO identity_accounts(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)",
                    account, email, "Synthetic account", "test-password",
                )
            await tx.execute(
                "INSERT INTO identity_sessions(id,subject_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
                session, operator,
            )
            await tx.execute(
                """INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES($1,$2,'operator',$3)""",
                uuid4(), operator, ["identity.businesses.manage", "identity.membership.manage",
                                    "identity.private-seller.assign", "identity.private-seller.review"],
            )
            await tx.execute(
                """INSERT INTO identity_private_applications
                (id,subject_id,revision,status,identity_name,contact,payout_reference)
                VALUES($1,$2,1,'pending','Synthetic seller','seller@example.test','DEMO-test')""",
                application, subject,
            )

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as identity:
            async def produce(path, body, operation):
                response = await identity.post(path, json=body, headers={
                    **token(signing, settings, settings.auth_audience, operator, "access", sid=str(session)),
                    "Idempotency-Key": operation,
                })
                assert response.status_code == 200, response.text
                return response.json()

            business = await produce("/v1/businesses", {
                "legal_name": "Synthetic dealer", "public_name": "Synthetic dealer",
                "kind": "dealer", "capabilities": ["sales"], "sample": True,
                "assurance_reference": "test-assurance", "reason": "Synthetic onboarding",
            }, "test-business")
            await produce("/v1/memberships", {
                "business_id": business["id"], "subject_id": str(subject),
                "capabilities": ["business.stock.write"], "intervention_scope": "Stock updates",
                "reason": "Synthetic membership",
            }, "test-member")
            review = await produce("/v1/private-reviews", {
                "application_id": str(application), "reviewer_id": str(operator),
                "reason": "Synthetic assignment",
            }, "test-assignment")
            decision = await produce(f"/v1/private-reviews/{review['id']}/verdict", {
                "revision": review["revision"], "application_revision": review["application_revision"],
                "state": "correction", "reason": "Synthetic correction",
            }, "test-verdict")

            member_path = f"{SCOPED}/businesses/{business['id']}/members/{subject}"
            review_path = f"{SCOPED}/subjects/{subject}/reviews/{review['id']}"
            catalog_headers = token(signing, settings, "identity", "catalog")
            assert (await identity.get(member_path, headers=catalog_headers)).json() == {
                "business_id": business["id"], "subject_id": str(subject), "revision": 1,
            }
            assert (await identity.get(review_path, headers=catalog_headers)).json() == {
                "subject_id": str(subject), "review_id": review["id"], "application_id": str(application),
                "application_revision": decision["application_revision"], "revision": decision["revision"],
            }

            received = {}
            authority_available = False

            async def receive(client, method, path, *, json, headers):
                assert method == "POST"
                destination = client.dependency
                claims = jwt.decode(headers["Authorization"].split()[1], signing.public_key(),
                                    algorithms=["RS256"], audience=destination, issuer=settings.auth_issuer)
                assert (claims["aud"], claims["sub"], claims["type"]) == (destination, json["source"], "service")
                assert headers["X-Request-ID"] == json["request_id"]
                kind, data = json["type"], json["data"]
                if destination == "communications":
                    assert path == COMMUNICATIONS_PATH and kind in {ASSIGNED, PRIVATE_SELLER}
                else:
                    assert path == INVALIDATION_PATH
                    if kind == BUSINESS_ONBOARDED:
                        event = BusinessOnboarded.model_validate(data)
                        response = await identity.get(f"/v1/businesses/{event.business_id}")
                        assert response.json()["revision"] >= event.revision
                    elif kind == MEMBERSHIP:
                        event = Membership.model_validate(data)
                        path = f"{SCOPED}/businesses/{event.business_id}/members/{event.subject_id}"
                        headers = catalog_headers if authority_available else {}
                        response = await identity.get(path, headers=headers)
                        if response.status_code != 200:
                            return httpx.Response(503)
                        current = CurrentMembership.model_validate(response.json())
                        assert (current.business_id, current.subject_id) == (event.business_id, event.subject_id)
                        assert current.revision >= event.revision
                    else:
                        assert kind == PRIVATE_SELLER
                        event = PrivateSellerReviewed.model_validate(data)
                        path = f"{SCOPED}/subjects/{event.subject_id}/reviews/{event.review_id}"
                        headers = catalog_headers if authority_available else {}
                        response = await identity.get(path, headers=headers)
                        if response.status_code != 200:
                            return httpx.Response(503)
                        current = CurrentPrivateReview.model_validate(response.json())
                        assert (current.subject_id, current.review_id, current.application_id) == (
                            event.subject_id, event.review_id, event.application_id,
                        )
                        assert current.revision >= event.revision
                        assert current.application_revision >= event.application_revision
                received[destination, kind] = json["id"]
                return httpx.Response(200)

            async def rows():
                async with pool.acquire() as tx:
                    result = await tx.fetch(
                        """SELECT destination,envelope->>'type' AS kind,event_id,attempts,delivered_at
                        FROM outbox WHERE destination IN ('catalog','communications-private-review')"""
                    )
                return {(row["destination"], row["kind"]): row for row in result}

            monkeypatch.setattr(DependencyClient, "request", receive)
            monkeypatch.delenv("BT_EVENT_PRIVATE_KEY", raising=False)
            stop = asyncio.Event()
            stop.set()
            module = next(module for module in app.state.modules if module.id == "L02.private-review")
            await module.load("workers.py:run")(app, stop)
            assert all(row["attempts"] == 0 and row["delivered_at"] is None for row in (await rows()).values())
            assert not received

            monkeypatch.setenv("BT_EVENT_PRIVATE_KEY", signing.private_bytes(
                Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()
            ).decode())
            await tick_worker(app, monkeypatch)
            first = await rows()
            pending = {("catalog", MEMBERSHIP), ("catalog", PRIVATE_SELLER)}
            assert set(first) == pending | {
                ("catalog", BUSINESS_ONBOARDED), ("communications-private-review", ASSIGNED),
                ("communications-private-review", PRIVATE_SELLER),
            }
            for key, row in first.items():
                assert row["attempts"] == 1
                assert (row["delivered_at"] is None) == (key in pending)
            assert set(received) == {
                ("catalog", BUSINESS_ONBOARDED), ("communications", ASSIGNED), ("communications", PRIVATE_SELLER),
            }

            async with pool.acquire() as tx:
                await tx.execute("UPDATE outbox SET available_at=now() WHERE delivered_at IS NULL")
            authority_available = True
            await tick_worker(app, monkeypatch)
            for key, row in (await rows()).items():
                assert row["event_id"] == first[key]["event_id"]
                assert row["attempts"] == (2 if key in pending else 1)
                assert row["delivered_at"] is not None
                destination = "catalog" if key[0] == "catalog" else "communications"
                assert received[destination, key[1]] == str(row["event_id"])
    finally:
        await pool.close()
