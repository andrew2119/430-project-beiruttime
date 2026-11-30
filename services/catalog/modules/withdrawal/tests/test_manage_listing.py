"""Real Catalog database: pause, resume, relist and the publication of a relisted draft."""
import io
import json
from datetime import timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_runtime.app.db import create_pool
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from PIL import Image

pytest_plugins = ["bt_runtime.testing"]

MODULES = Path(__file__).resolve().parents[2]
FACTS = {
    "brand": "Synthetic", "model": "Sample watch", "reference": "Sample", "year": 2020,
    "condition": "Synthetic test condition", "component_wear": {"case": "Illustrative condition"},
    "location": "Beirut", "included": [], "no_documents": True, "modified": False,
    "modifications": [], "ownership_confirmed": True, "sale_mode": "fixed_price",
    "currency": "USD", "price_minor": 500000,
}


class Orders:
    """The answers Orders gives for one watch; its own rules are proved in the Orders tests."""

    def __init__(self):
        self.watch = None
        self.commands = []
        self.lose_next = False
        self.drop_next = False
        self.refuse_next = False
        self.meanwhile = None

    def register(self, body):
        held = self.watch
        if held and not (held["status"] == "withdrawn" and body["listing_revision"] > held["listing_revision"]):
            return {"status": "denied", "code": "watch_already_registered"}
        self.watch = {
            "watch_id": body["watch_id"], "listing_id": body["listing_id"], "sale_mode": body["sale_mode"],
            "listing_revision": body["listing_revision"], "status": "available", "source_id": None,
            "revision": (held["revision"] + 1) if held else 1, "is_demo": False,
        }
        return {"status": "succeeded", "resource_id": body["watch_id"], "watch": self.watch}

    def command(self, path, body):
        self.commands.append(body)
        if path.endswith("/edit-complete"):
            if self.watch["status"] != "editing" or self.watch["source_id"] != body["source_id"]:
                return {"status": "denied", "code": "edit_fence_mismatch"}
            self.watch.update(status="available", source_id=None, listing_revision=body["listing_revision"])
        else:
            if self.watch["status"] != "available" or body["expected_revision"] != self.watch["revision"]:
                return {"status": "denied", "code": "watch_committed"}
            self.watch.update(
                status="withdrawn" if body["kind"] == "withdraw" else "editing", source_id=body["source_id"]
            )
        self.watch["revision"] += 1
        return {"status": "succeeded", "watch": dict(self.watch)}


@pytest_asyncio.fixture
async def seller(database_url, monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", key)
    app = create_app(Settings(database_url=database_url, service_name="catalog", modules_path=MODULES))
    app.state.pool = await create_pool(database_url)
    app.state.withdrawal_operator_id = uuid4()
    owner, other = uuid4(), uuid4()
    orders, quotes = Orders(), {}

    async def upstream(request):
        path = request.url.path
        if request.url.host == "identity":
            if path == "/internal/v1/listing-eligibility/validate":
                binding = json.loads(request.content)
                now = "2026-11-30T00:00:00+00:00"
                return httpx.Response(200, json={
                    **binding, "state": "eligible", "revision": 1, "pending_reason": None, "next_actor": None,
                    "next_review_at": None, "current": True, "duplicate_review": "clear",
                    "proof_listing_id": binding["listing_id"], "proof_watch_id": binding["watch_id"],
                    "proof_identity_digest": binding["identity_digest"], "proof_revision": 1,
                    "code_issued_at": now, "proof_submitted_at": now, "single_use_code_consumed": True,
                    "reviewed": True,
                })
            actor = request.headers.get("Authorization", "").removeprefix("Bearer ")
            return httpx.Response(200, json={
                "actor": {"subject_id": actor, "session_id": "synthetic"}, "roles": ["private_seller"],
                "permissions": ["identity.listings.publish"], "organizations": [], "organization_grants": [],
            })
        if request.url.host == "pricing":
            return httpx.Response(200, json=quotes[path.split("/")[-1]])
        if request.method == "GET":
            return httpx.Response(200, json=orders.watch)
        body = json.loads(request.content)
        if path == "/internal/v1/watches/register":
            return httpx.Response(200, json=orders.register(body))
        if orders.meanwhile:
            meanwhile, orders.meanwhile = orders.meanwhile, None
            await meanwhile()
        if orders.drop_next:
            orders.drop_next = False
            return httpx.Response(503)
        if orders.refuse_next:
            orders.refuse_next = False
            # Orders refuses because the watch moved on; the next try therefore carries a new key.
            orders.watch["revision"] += 1
            return httpx.Response(200, json={"status": "denied", "code": "watch_committed"})
        answer = orders.command(path, body)
        if orders.lose_next:
            orders.lose_next = False
            return httpx.Response(503)
        return httpx.Response(200, json=answer)

    app.state.catalog_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(upstream))
        for name in ("identity", "orders", "pricing", "catalog", "communications", "trust", "auction")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://catalog")

    def headers(revision, key=None, actor=owner):
        return {"Authorization": f"Bearer {actor}", "If-Match": str(revision),
                "Idempotency-Key": key or str(uuid4())}

    created = await client.post("/v1/seller/listings", headers=headers(1), json={"facts": FACTS})
    assert created.status_code == 201, created.text
    listing = UUID(created.json()["id"])
    image = io.BytesIO()
    Image.new("RGB", (80, 80), "gray").save(image, format="JPEG")
    uploaded = await client.post(
        f"/v1/seller/listings/{listing}/media",
        headers={**headers(created.json()["revision"]), "X-Media-Kind": "public_photo",
                 "X-Public-Safe": "true", "Content-Type": "application/octet-stream"},
        content=image.getvalue(),
    )
    assert uploaded.status_code == 201, uploaded.text

    async def publish(revision):
        now = await app.state.pool.fetchval("SELECT clock_timestamp()")
        quote_id = str(uuid4())
        quotes[quote_id] = {
            "id": quote_id, "owner_id": str(owner), "revision": 1, "subject_id": str(listing),
            "subject_revision": revision, "purpose": "purchase", "source": "sample", "source_verified": False,
            "schedule_id": "usd-v2", "currency": "USD", "price_minor": 500000, "minor_unit_exponent": 2,
            "buyer_fee_minor": 15000, "seller_commission_minor": 25000, "seller_net_minor": 475000,
            "shipping_minor": 0, "tax_minor": 0, "payable_minor": 515000, "sample": True, "rounding": "half_up",
            "fx": None, "commission_basis": "price_excluding_buyer_fee_shipping_tax",
            "policy": {"revision": 2, "buyer_fee_bps": 300, "seller_commission_bps": 500,
                       "shipping": "sample_zero", "tax": "sample_zero", "fx": "not_applied",
                       "currency_exponents": {"USD": 2, "LBP": 2}},
            "created_at": now.isoformat(), "expires_at": (now + timedelta(minutes=15)).isoformat(),
        }
        response = await client.post(
            f"/v1/seller/listings/{listing}/publish", headers=headers(revision),
            json={"fee_quote_id": quote_id, "rules_version": "usd-v2"},
        )
        assert response.status_code == 200, response.text
        return response.json()

    async def act(action, revision, key=None, actor=owner):
        return await client.post(f"/v1/seller/listings/{listing}/{action}", headers=headers(revision, key, actor))

    async def withdraw(revision):
        return await client.post(
            f"/v1/listings/{listing}/withdrawals", headers=headers(revision),
            json={"reason": "Unavailable watch"},
        )

    async def public():
        return (await client.get(f"/v1/listings/{listing}/publication")).status_code

    async def save(revision, facts):
        return await client.put(f"/v1/seller/listings/{listing}", headers=headers(revision),
                                json={"facts": facts})

    app.state.save = save
    published = await publish(uploaded.json()["listing"]["revision"])
    try:
        yield app, orders, published["revision"], other, publish, act, withdraw, public
    finally:
        await client.aclose()
        await app.state.pool.close()
        for dependency in app.state.catalog_clients.values():
            await dependency.aclose()


@pytest.mark.asyncio
async def test_pause_hides_the_listing_and_holds_the_watch_until_resume(seller):
    app, orders, revision, other, publish, act, withdraw, public = seller
    paused = await act("pause", revision, "pause-once")
    assert paused.status_code == 200, paused.text
    assert (paused.json()["status"], paused.json()["revision"]) == ("paused", revision + 1)
    assert orders.watch["status"] == "editing"
    assert await public() == 404
    assert (await act("pause", revision, "pause-once")).json() == paused.json()
    assert len(orders.commands) == 1
    assert (await act("relist", revision + 1)).status_code == 409
    resumed = await act("resume", revision + 1)
    assert resumed.status_code == 200, resumed.text
    assert (resumed.json()["status"], resumed.json()["revision"]) == ("published", revision + 1)
    assert (orders.watch["status"], orders.watch["listing_revision"]) == ("available", revision + 1)
    assert await public() == 200


@pytest.mark.asyncio
async def test_a_lost_orders_answer_is_finished_by_trying_again(seller):
    app, orders, revision, other, publish, act, withdraw, public = seller
    orders.lose_next = True
    assert (await act("pause", revision)).status_code == 503
    assert await public() == 404
    paused = await act("pause", revision)
    assert paused.json()["status"] == "paused", paused.text
    orders.lose_next = True
    assert (await act("resume", revision + 1)).status_code == 503
    resumed = await act("resume", revision + 1)
    assert resumed.json()["status"] == "published", resumed.text
    assert len(orders.commands) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("held", ["reserved", "fenced", "editing", "withdrawn"])
async def test_a_held_or_sold_watch_cannot_be_paused(seller, held):
    app, orders, revision, other, publish, act, withdraw, public = seller
    orders.watch.update(status=held, source_id=str(uuid4()))
    refused = await act("pause", revision)
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "listing_committed"
    assert not orders.commands
    assert await public() == 200


@pytest.mark.asyncio
async def test_only_the_seller_of_the_current_revision_may_pause(seller):
    app, orders, revision, other, publish, act, withdraw, public = seller
    assert (await act("pause", revision, actor=other)).status_code == 403
    assert (await act("pause", revision + 1)).status_code == 409
    assert (await act("resume", revision)).status_code == 409
    assert not orders.commands


@pytest.mark.asyncio
async def test_a_relisted_draft_publishes_and_can_be_withdrawn_again(seller):
    app, orders, revision, other, publish, act, withdraw, public = seller
    assert (await act("relist", revision)).status_code == 409
    withdrawn = await withdraw(revision)
    assert withdrawn.json()["status"] == "succeeded", withdrawn.text
    relisted = await act("relist", revision + 1)
    assert relisted.status_code == 200, relisted.text
    assert (relisted.json()["status"], relisted.json()["revision"]) == ("draft", revision + 2)
    assert await public() == 404
    published = await publish(revision + 2)
    assert published["status"] == "published"
    assert orders.watch["status"] == "available"
    assert await public() == 200
    again = await withdraw(published["revision"])
    assert again.json()["status"] == "succeeded", again.text
    assert await app.state.pool.fetchval("SELECT status FROM catalog_listings") == "withdrawn"


@pytest.mark.asyncio
async def test_nothing_else_starts_while_orders_is_asked_to_hold(seller):
    app, orders, revision, other, publish, act, withdraw, public = seller
    seen = []

    async def meanwhile():
        seen.append((await withdraw(revision)).status_code)
        seen.append((await withdraw(revision + 1)).status_code)

    orders.meanwhile = meanwhile
    assert (await act("pause", revision)).status_code == 200
    assert seen == [409, 409]
    assert len(orders.commands) == 1


@pytest.mark.asyncio
async def test_a_pause_orders_never_heard_can_be_resumed(seller):
    app, orders, revision, other, publish, act, withdraw, public = seller
    orders.drop_next = True
    assert (await act("pause", revision)).status_code == 503
    assert orders.watch["status"] == "available"
    resumed = await act("resume", revision + 1)
    assert resumed.status_code == 200, resumed.text
    assert (orders.watch["status"], orders.watch["listing_revision"]) == ("available", revision + 1)
    assert await public() == 200


@pytest.mark.asyncio
async def test_a_refused_hold_leaves_the_listing_as_it_was(seller):
    app, orders, revision, other, publish, act, withdraw, public = seller
    orders.refuse_next = True
    assert (await act("pause", revision)).status_code == 409
    assert await public() == 200
    row = await app.state.pool.fetchrow("SELECT status,revision FROM catalog_listings")
    assert (row["status"], row["revision"]) == ("published", revision)
    assert (await act("pause", revision)).status_code == 200


@pytest.mark.asyncio
async def test_a_relisted_draft_keeps_its_sale_method(seller):
    app, orders, revision, other, publish, act, withdraw, public = seller
    await withdraw(revision)
    relisted = await act("relist", revision + 1)
    changed = await app.state.save(
        revision + 2, {**FACTS, "sale_mode": "auction", "price_minor": None}
    )
    assert relisted.status_code == 200, relisted.text
    assert changed.status_code == 409, changed.text
    assert changed.json()["error"]["code"] == "sale_mode_fixed"
