"""Two services: a fixed-price reservation leaves "still confirming" once the running Pricing app commits it.

Pricing runs as its own process, with its own database and restricted runtime role, and answers over HTTP, so
the answer Orders reads is the one Pricing's commitment route gives. Identity, Catalog and the quote read used to
reserve are stand-ins.
"""

import asyncio
import json
import os
import secrets
import socket
import subprocess
import sys
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote, urlparse, urlunparse
from uuid import UUID, uuid4

import asyncpg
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

HERE = Path(__file__).resolve()
ROOT = next((folder for folder in HERE.parents if (folder / "services/pricing/runtime").is_dir()), None)
if ROOT is None:
    pytest.skip("needs the Pricing source, which the Orders-only test image does not carry", allow_module_level=True)
PRICING = ROOT / "services/pricing"
SHARED = [ROOT / "packages" / name / "src" for name in ("runtime", "events", "bulkheads", "contracts-core")]


@asynccontextmanager
async def pricing_database():
    """A disposable Pricing database: an owner that migrates and seeds, and the restricted role the app runs as."""
    admin_url = os.environ["TEST_DATABASE_ADMIN_URL"]
    parsed = urlparse(admin_url)
    name = "bt_test_pricing_" + uuid4().hex
    passwords = {name + "_owner": secrets.token_urlsafe(24), name: secrets.token_urlsafe(24)}
    owner, runtime = passwords
    owner_url, runtime_url = (
        urlunparse((parsed.scheme, f"{role}:{quote(password)}@{parsed.hostname}:{parsed.port or 5432}",
                    "/" + name, "", parsed.query, ""))
        for role, password in passwords.items())
    admin = await asyncpg.connect(admin_url)
    try:
        for role, password in passwords.items():
            await admin.execute(await admin.fetchval(
                "SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE',"
                " $1::text,$2::text)", role, password))
        await admin.execute(f'CREATE DATABASE "{name}" OWNER "{owner}"')
        setup = await asyncpg.connect(urlunparse(parsed._replace(path="/" + name)))
        try:
            await setup.execute(f'''REVOKE ALL ON DATABASE "{name}" FROM PUBLIC;
                GRANT CONNECT ON DATABASE "{name}" TO "{runtime}";
                REVOKE ALL ON SCHEMA public FROM PUBLIC;
                ALTER SCHEMA public OWNER TO "{owner}";
                GRANT USAGE ON SCHEMA public TO "{runtime}";
                ALTER DEFAULT PRIVILEGES FOR ROLE "{owner}" IN SCHEMA public
                  GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO "{runtime}";
                ALTER DEFAULT PRIVILEGES FOR ROLE "{owner}" IN SCHEMA public
                  GRANT USAGE,SELECT ON SEQUENCES TO "{runtime}";''')
        finally:
            await setup.close()
        await db.migrate(owner_url, PRICING / "modules")
        yield owner_url, runtime_url
    finally:
        try:
            await admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
            await admin.execute(f'DROP ROLE IF EXISTS "{runtime}"')
            await admin.execute(f'DROP ROLE IF EXISTS "{owner}"')
        finally:
            await admin.close()


@asynccontextmanager
async def running_pricing(directory, database_url, public_key):
    """Run the Pricing app on a free local port, yielding its address and log once it reports ready."""
    contracts = directory / "pricing-contracts"
    subprocess.run(
        [sys.executable, str(ROOT / "infra/foundation/package-contracts.py"), str(contracts)], cwd=ROOT, check=True
    )
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    # None of this test's own settings or database credentials reach Pricing.
    environment = {
        **{name: value for name, value in os.environ.items()
           if not name.startswith(("BT_", "TEST_")) and name != "OWNER_URL"},
        "PYTHONPATH": os.pathsep.join(map(str, [PRICING / "runtime", PRICING, contracts, *SHARED])),
        "BT_SERVICE_NAME": "pricing",
        "BT_DATABASE_URL": database_url,
        "BT_MODULES_PATH": str(PRICING / "modules"),
        "BT_SERVICE_AUTH_PUBLIC_KEY": public_key,
    }
    log = directory / "pricing.log"
    with log.open("wb") as output:
        process = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "service_app.main:create_app", "--factory",
             "--host", "127.0.0.1", "--port", str(port)],
            cwd=PRICING / "runtime", env=environment, stdout=output, stderr=subprocess.STDOUT,
        )
    try:
        url = f"http://127.0.0.1:{port}"
        ready = False
        async with httpx.AsyncClient(base_url=url, timeout=2) as probe_client:
            for _ in range(150):
                if process.poll() is not None:
                    break
                try:
                    ready = (await probe_client.get("/health/ready")).status_code == 200
                    if ready:
                        break
                except httpx.TransportError:
                    pass
                await asyncio.sleep(0.2)
        assert ready, "Pricing did not become ready:\n" + log.read_text(errors="replace")[-4000:]
        yield url, log
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=10)


@pytest.mark.asyncio
async def test_reservation_leaves_still_confirming_when_the_running_pricing_app_commits_it(
    database_url, monkeypatch, tmp_path
):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    public = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode()
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", private)
    monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
    now = datetime.now(timezone.utc)
    reviewed_at, expires_at = now - timedelta(minutes=1), now + timedelta(minutes=14)
    buyer, quote_id = str(uuid4()), str(uuid4())
    watch = {"watch_id": str(uuid4()), "listing_id": str(uuid4()), "seller_id": str(uuid4()),
             "organization_id": None, "listing_revision": 1, "sale_mode": "fixed", "is_demo": False}
    money = {"currency": "USD", "price_minor": 120000, "buyer_fee_minor": 3600, "seller_commission_minor": 6000,
             "seller_net_minor": 114000, "shipping_minor": 0, "tax_minor": 0, "payable_minor": 123600}
    reviewed = {"id": quote_id, "owner_id": buyer, "subject_id": watch["listing_id"], "subject_revision": 1,
                "source": "listing", "source_verified": True, "purpose": "purchase", "revision": 1,
                "reviewed_at": reviewed_at.isoformat(), "expires_at": expires_at.isoformat(), **money}
    retained = {**reviewed, "sample": True, "schedule_id": "usd-v2", "minor_unit_exponent": 2,
                "rounding": "half_up", "policy": {"revision": 2, "rounding": "half_up"}}

    def stand_in(request):
        if request.url.host == "identity":
            return httpx.Response(200, json={
                "actor": {"subject_id": buyer, "session_id": "test", "organization_id": None},
                "roles": ["buyer"], "permissions": [], "organizations": [], "organization_grants": []})
        if request.url.host == "catalog":
            return httpx.Response(200, json={
                "id": watch["listing_id"], "physical_watch_id": watch["watch_id"], "revision": 1,
                "status": "published", "seller_type": "private"})
        if request.url.path == f"/v1/quotes/{quote_id}":
            return httpx.Response(200, json=reviewed)
        return httpx.Response(404)

    async with pricing_database() as (pricing_owner_url, pricing_runtime_url):
        seed = await asyncpg.connect(pricing_owner_url)
        try:
            await seed.execute(
                """INSERT INTO l07_quotes
                (id,owner_id,idempotency_key,request_hash,snapshot,created_at,expires_at,reviewed_at)
                VALUES($1,$2,'reservation-quote','reservation-quote',$3::jsonb,$4,$5,$4)""",
                UUID(quote_id), UUID(buyer), json.dumps(retained), reviewed_at, expires_at)
        finally:
            await seed.close()

        app = create_app(Settings(database_url=database_url, service_name="orders", service_auth_public_key=public))
        app.state.pool = await db.create_pool(database_url)
        app.state.allocation_clients = {}
        try:
            for name in ("identity", "pricing", "catalog", "communications"):
                app.state.allocation_clients[name] = DependencyClient(
                    name, "http://" + name, transport=httpx.MockTransport(stand_in))
            async with running_pricing(tmp_path, pricing_runtime_url, public) as (pricing_base, log), \
                    httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders") as client:
                token = jwt.encode(
                    {"sub": "catalog", "iss": "beirut-time-identity", "aud": "orders", "type": "service",
                     "iat": now, "exp": now + timedelta(minutes=5)}, private, algorithm="RS256")
                registered = await client.post(
                    "/internal/v1/watches/register", json=watch,
                    headers={"Authorization": "Bearer " + token, "Idempotency-Key": str(uuid4())})
                assert registered.json()["status"] == "succeeded", registered.text
                signed_in = {"Authorization": "Bearer " + buyer}
                reserved = await client.post(
                    "/v1/exact-reservations",
                    json={"watch_id": watch["watch_id"], "quote_id": quote_id, "expected_revision": 1},
                    headers={**signed_in, "Idempotency-Key": str(uuid4())})
                assert reserved.json()["status"] == "succeeded", reserved.text
                order_id = UUID(reserved.json()["resource_id"])

                async def buyer_sees():
                    response = await client.get(f"/v1/orders/{order_id}/checkout", headers=signed_in)
                    assert response.status_code == 200, response.text
                    return response.json()["pricing_commit_state"]

                assert await buyer_sees() == "pending"

                # From here every Pricing request goes to the running app.
                await app.state.allocation_clients["pricing"].aclose()
                app.state.allocation_clients["pricing"] = DependencyClient("pricing", pricing_base, timeout=5)
                assert await relay_commitments(app.state.pool, app.state.allocation_clients["pricing"]) == 1

                last_error = await app.state.pool.fetchval(
                    "SELECT last_error FROM l13_quote_commitments WHERE order_id=$1", order_id)
                assert await buyer_sees() == "acknowledged", (last_error, log.read_text(errors="replace")[-4000:])
                check = await asyncpg.connect(pricing_owner_url)
                try:
                    assert await check.fetchval(
                        "SELECT order_id FROM l14_quote_commitments WHERE quote_id=$1", UUID(quote_id)) == order_id
                finally:
                    await check.close()
        finally:
            try:
                for dependency in app.state.allocation_clients.values():
                    await dependency.aclose()
            finally:
                await app.state.pool.close()
