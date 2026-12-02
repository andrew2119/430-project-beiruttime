"""A buyer links a watch they own to a customization request, and Catalog keeps exactly one link per operation."""

import importlib.util
import json
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from bt_bulkheads import DependencyClient
from bt_runtime.modules import discover

# The reservation, the released sale and the Identity double are the journal tests' own.
_spec = importlib.util.spec_from_file_location(
    "linked_business_journal", Path(__file__).resolve().parents[2] / "journal/tests/test_business_journal.py"
)
_journal = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_journal)
shop = _journal.shop
MODULES = Path(__file__).resolve().parents[2]


class Catalog:
    """Catalog's request and binding endpoints, keeping each operation once as Catalog's retain() does."""

    def __init__(self, public):
        self.public, self.requests, self.bindings, self.kept, self.sent, self.lose = public, {}, {}, {}, [], 0

    def add(self, buyer, context="owned_watch"):
        request_id = str(uuid4())
        self.requests[request_id] = {"id": request_id, "revision": 1, "buyer_id": buyer, "brand_id": str(uuid4()),
                                     "status": "submitted", "watch_context": context}
        self.bindings[request_id] = {"request_id": request_id, "request_revision": 1, "binding_revision": 0,
                                     "watch_id": None, "assessor_id": None, "approver_id": None,
                                     "quality_reviewer_id": None, "recovery_operator_id": None}
        return request_id

    def __call__(self, request):
        token = request.headers.get("Authorization", "").removeprefix("Bearer ")
        try:
            claims = jwt.decode(token, self.public, algorithms=["RS256"], audience="catalog")
        except jwt.InvalidTokenError:
            return httpx.Response(401)
        if claims["sub"] != "orders" or claims["type"] != "service":
            return httpx.Response(403)
        parts = request.url.path.split("/")
        if parts[:4] != ["", "internal", "v2", "customization-requests"] or parts[4] not in self.requests:
            return httpx.Response(404)
        request_id, binding = parts[4], self.bindings[parts[4]]
        if request.method == "GET":
            return httpx.Response(200, json=self.requests[request_id] if len(parts) == 5 else binding)
        command = json.loads(request.content)
        self.sent.append(command)
        kept = self.kept.get(command["operation_id"])
        if kept is None:
            if command["expected_binding_revision"] != binding["binding_revision"]:
                return httpx.Response(409, json={"error": {"code": "stale_revision", "message": "stale"}})
            binding.update(watch_id=command["watch_id"], binding_revision=binding["binding_revision"] + 1)
            kept = self.kept[command["operation_id"]] = dict(binding)
        if self.lose:
            # Catalog kept the link but its answer never arrived.
            self.lose -= 1
            return httpx.Response(503)
        return httpx.Response(200, json=kept)


async def released(database_url, order_id):
    await _journal.keep_quote(database_url, order_id)
    await _journal.post_held_payment(database_url, order_id)
    movement = await _journal.waiting_release(database_url, order_id, 125000, 114000)
    await _journal.confirm_movement(
        database_url, order_id, movement, 125000, [("buyer_held", 125000), ("simulated_clearing", -125000)])


@pytest.fixture
def catalog(shop, monkeypatch):
    client = shop[0]
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    double = Catalog(key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode())
    clients = client._transport.app.state.allocation_clients
    clients["catalog"] = DependencyClient("catalog", "http://catalog", transport=httpx.MockTransport(double))
    return double


async def watch_of(database_url, order_id):
    connection = await asyncpg.connect(database_url)
    try:
        return str(await connection.fetchval("SELECT watch_id FROM l08_orders WHERE id=$1", UUID(order_id)))
    finally:
        await connection.close()


def link(order_id, request_revision=1, expected=0):
    return {"order_id": order_id, "request_revision": request_revision, "expected_binding_revision": expected}


@pytest.mark.asyncio
async def test_buyer_links_an_owned_watch_once_even_when_the_answer_is_lost(shop, catalog, database_url):
    client, _, reservation = shop
    order_id, buyer = await reservation(uuid4())
    await released(database_url, order_id)
    watch = await watch_of(database_url, order_id)
    request_id = catalog.add(buyer["Authorization"].removeprefix("Bearer "))
    path = "/v1/customization-watches/" + request_id

    choices = await client.get(path, headers=buyer)
    assert choices.status_code == 200, choices.text
    assert [item["watch_id"] for item in choices.json()["watches"]] == [watch]
    assert choices.json()["watch_context"] == "owned_watch" and choices.json()["link"] is None

    catalog.lose = 1
    key = {**buyer, "Idempotency-Key": "link-" + request_id}
    first = await client.post(path, json=link(order_id), headers=key)
    assert first.status_code == 202, first.text
    assert first.json()["state"] == "pending"

    # The retry repeats the same retained operation; Catalog replays it rather than linking twice.
    again = await client.post(path, json=link(order_id), headers=key)
    assert again.status_code == 200, again.text
    body = again.json()
    assert (body["state"], body["operation_id"], body["watch_id"]) == ("linked", first.json()["operation_id"], watch)
    assert body["binding"]["watch_id"] == watch and body["binding"]["binding_revision"] == 1
    assert len(catalog.sent) == 2 and catalog.sent[0] == catalog.sent[1]
    assert catalog.sent[0]["source_revision"] == 1 and len(catalog.kept) == 1

    # A settled operation answers from its record without asking Catalog again.
    replay = await client.post(path, json=link(order_id), headers=key)
    assert replay.status_code == 200 and replay.json()["operation_id"] == body["operation_id"]
    assert len(catalog.sent) == 2
    conflict = await client.post(path, json=link(order_id, expected=1), headers=key)
    assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "idempotency_conflict"

    # A later link for the same request carries the next source revision.
    later = await client.post(path, json=link(order_id, expected=1), headers={**buyer, "Idempotency-Key": "relink"})
    assert later.status_code == 200, later.text
    assert catalog.sent[-1]["source_revision"] == 2
    shown = (await client.get(path, headers=buyer)).json()
    assert shown["watch_id"] == watch and shown["link"]["state"] == "linked"


@pytest.mark.asyncio
async def test_the_relay_retries_the_same_operation_after_a_lost_answer(shop, catalog, database_url):
    client, _, reservation = shop
    order_id, buyer = await reservation(uuid4())
    await released(database_url, order_id)
    request_id = catalog.add(buyer["Authorization"].removeprefix("Bearer "))
    catalog.lose = 1
    first = await client.post("/v1/customization-watches/" + request_id, json=link(order_id),
                              headers={**buyer, "Idempotency-Key": "relayed"})
    assert first.status_code == 202, first.text
    connection = await asyncpg.connect(database_url)
    try:
        await connection.execute("UPDATE l15_watch_links SET next_attempt_at=now() WHERE operation_id=$1",
                                 UUID(first.json()["operation_id"]))
        module = next(item for item in discover(MODULES) if item.id == "L15.customization-watches")
        assert await module.load("relay.py:settle")(client._transport.app) == 1
        assert await connection.fetchval("SELECT state FROM l15_watch_links WHERE operation_id=$1",
                                         UUID(first.json()["operation_id"])) == "linked"
    finally:
        await connection.close()
    assert len(catalog.sent) == 2 and catalog.sent[0] == catalog.sent[1]


@pytest.mark.asyncio
async def test_a_watch_the_buyer_does_not_own_is_refused(shop, catalog, database_url):
    client, person, reservation = shop
    order_id, buyer = await reservation(uuid4())
    request_id = catalog.add(buyer["Authorization"].removeprefix("Bearer "))
    path = "/v1/customization-watches/" + request_id
    # Paid but still held is not ownership yet.
    await _journal.keep_quote(database_url, order_id)
    await _journal.post_held_payment(database_url, order_id)
    held = await client.post(path, json=link(order_id), headers={**buyer, "Idempotency-Key": "held"})
    assert held.status_code == 403 and held.json()["error"]["code"] == "watch_not_owned", held.text
    assert (await client.get(path, headers=buyer)).json()["watches"] == []

    # Another buyer's released purchase never becomes this buyer's watch.
    movement = await _journal.waiting_release(database_url, order_id, 125000, 114000)
    await _journal.confirm_movement(
        database_url, order_id, movement, 125000, [("buyer_held", 125000), ("simulated_clearing", -125000)])
    stranger, headers = person()
    theirs = catalog.add(stranger)
    refused = await client.post("/v1/customization-watches/" + theirs, json=link(order_id),
                                headers={**headers, "Idempotency-Key": "not-mine"})
    assert refused.status_code == 403 and refused.json()["error"]["code"] == "watch_not_owned", refused.text
    # Nor may anyone link a watch to a request someone else sent.
    other = await client.post(path, json=link(order_id), headers={**headers, "Idempotency-Key": "their-request"})
    assert other.status_code == 403, other.text
    assert catalog.sent == []


@pytest.mark.asyncio
async def test_stale_or_brand_supplied_requests_are_refused_before_anything_is_kept(shop, catalog, database_url):
    client, _, reservation = shop
    order_id, buyer = await reservation(uuid4())
    await released(database_url, order_id)
    subject = buyer["Authorization"].removeprefix("Bearer ")
    request_id = catalog.add(subject)
    stale = await client.post("/v1/customization-watches/" + request_id, json=link(order_id, request_revision=2),
                              headers={**buyer, "Idempotency-Key": "stale"})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "stale_revision", stale.text
    behind = await client.post("/v1/customization-watches/" + request_id, json=link(order_id, expected=3),
                               headers={**buyer, "Idempotency-Key": "behind"})
    assert behind.status_code == 409 and behind.json()["error"]["code"] == "stale_revision", behind.text
    new_watch = catalog.add(subject, context="seller_base")
    plain = await client.post("/v1/customization-watches/" + new_watch, json=link(order_id),
                              headers={**buyer, "Idempotency-Key": "seller-base"})
    assert plain.status_code == 409 and plain.json()["error"]["code"] == "watch_not_needed", plain.text
    missing = await client.post("/v1/customization-watches/" + request_id, json=link(order_id), headers=buyer)
    assert missing.status_code == 422
    assert catalog.sent == []
    connection = await asyncpg.connect(database_url)
    try:
        assert await connection.fetchval("SELECT count(*) FROM l15_watch_links WHERE buyer_id=$1", UUID(subject)) == 0
    finally:
        await connection.close()
