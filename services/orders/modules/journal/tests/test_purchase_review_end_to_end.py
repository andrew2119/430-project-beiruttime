"""A buyer reviews a released purchase: Orders states the sale, Trust saves the review and anyone reads it."""

import importlib.util
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI

from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from bt_runtime.modules import Module

# The reservation, the release of the sale and the Identity double are the journal tests' own.
_spec = importlib.util.spec_from_file_location(
    "reviewed_business_journal", Path(__file__).with_name("test_business_journal.py")
)
_journal = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_journal)
shop = _journal.shop
REVIEWS = Path(__file__).resolve().parents[4] / "trust/modules/transaction-reviews"
TEXT = "الساعة مطابقة للصور. The handover was on time."


def trust_reviews():
    module = Module(
        id="L18.transaction-reviews", root=REVIEWS, routes=(), migrations=(),
        authorization=None, fixtures={}, hooks={}, workers=(),
    )
    return module.load("api.py:router")


@pytest.mark.asyncio
async def test_a_buyer_with_a_released_purchase_saves_a_review_that_the_public_reads(
    shop, database_url, database_owner_url, monkeypatch
):
    client, _, reservation = shop
    orders = client._transport.app
    business = uuid4()
    order_id, buyer = await reservation(business)
    await _journal.keep_quote(database_url, order_id)
    await _journal.post_held_payment(database_url, order_id)

    # Trust's tables on this test's database, made by their owner as its migration makes them.
    owner = await asyncpg.connect(database_owner_url)
    try:
        await owner.execute((REVIEWS / "migrations/L18_0001_transaction_reviews.sql").read_text())
    finally:
        await owner.close()

    # Orders accepts a service token signed with Trust's key, so Trust signs its own call.
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv("BT_TRUST_SERVICE_PRIVATE_KEY", key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    public = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    monkeypatch.setattr(orders.state, "settings", orders.state.settings.model_copy(
        update={"service_auth_public_key": public}))

    trust = FastAPI()
    trust.include_router(trust_reviews())

    @trust.middleware("http")
    async def identify(request, call_next):
        request.state.request_id = "purchase-review"
        return await call_next(request)

    trust.state.settings = Settings(database_url=database_url, service_name="trust")
    trust.state.pool = await db.create_pool(database_url)
    # The real Orders service answers Trust; Identity is the same double Orders asks.
    calls = DependencyClient("orders", "http://orders", transport=httpx.ASGITransport(app=orders))
    trust.state.transaction_review_clients = {"identity": orders.state.allocation_clients["identity"], "orders": calls}
    page = httpx.AsyncClient(transport=httpx.ASGITransport(app=trust), base_url="http://trust")
    try:
        # What the reviews page reads and repeats back: the purchase as Orders lists it to its buyer.
        movement = await _journal.waiting_release(database_url, order_id, 125000, 114000)
        await _journal.confirm_movement(
            database_url, order_id, movement, 125000, [("buyer_held", 125000), ("simulated_clearing", -125000)])
        listed = await client.get("/v1/releases/reviewable", headers=buyer)
        assert listed.status_code == 200, listed.text
        [purchase] = listed.json()["items"]
        command = {
            "operation_id": str(uuid4()), "subject_id": order_id, "watch_id": purchase["watch_id"],
            "actor_id": buyer["Authorization"].removeprefix("Bearer "),
            "organization_id": purchase["organization_id"], "expected_revision": 0,
            "source_revision": purchase["source_revision"], "quote_revision": purchase["quote_revision"],
            "policy_revision": purchase["policy_revision"], "kind": "create", "rating": 5, "text": TEXT,
        }
        saved = await page.post("/v1/transaction-reviews/purchases/" + order_id, json=command, headers=buyer)
        assert saved.status_code == 200, saved.text
        assert (saved.json()["state"], saved.json()["revision"]) == ("confirmed", 1), saved.text
        # The selling shop and the seller's own account both lead to it, without signing in.
        for seller in (str(business), purchase["seller_id"]):
            answer = await page.get("/v1/transaction-reviews/sellers/" + seller)
            assert answer.status_code == 200, answer.text
            body = answer.json()
            assert set(body) == {"items", "total", "average", "distribution", "page", "next_page"}
            assert (body["total"], body["average"], body["distribution"]) == (1, 5, [0, 0, 0, 0, 1])
            [review] = body["items"]
            assert set(review) == {"review_ref", "rating", "text", "reply"}
            assert (review["rating"], review["text"], review["reply"]) == (5, TEXT, None)
    finally:
        await page.aclose()
        await calls.aclose()
        await trust.state.pool.close()
