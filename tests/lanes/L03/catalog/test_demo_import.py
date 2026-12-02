import hashlib
import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4
import httpx
import pytest
from pydantic import ValidationError
from bt_bulkheads import DependencyClient
from bt_contracts.catalog.listings.v1 import CreateDraft
from bt_runtime.modules import discover
from .test_listing_lifecycle import image, headers, draft, quote_snapshot, catalog_modules

pytestmark = pytest.mark.asyncio


def allow_publication(api):
    """Answer Identity's listing review as eligible; every other Identity read keeps the shared fake."""
    shared = api.app.state.catalog_clients["identity"]

    async def answer(request):
        if request.url.path != "/internal/v1/listing-eligibility/validate":
            reply = await shared.request(
                request.method, request.url.path, params=request.url.params, content=request.content,
                headers={"Authorization": request.headers.get("Authorization", "")},
            )
            if not isinstance(reply, httpx.Response):
                return httpx.Response(503)
            return httpx.Response(reply.status_code, content=reply.content,
                                  headers={"Content-Type": reply.headers.get("Content-Type", "application/json")})
        binding = json.loads(request.content)
        now = datetime.now(timezone.utc).isoformat()
        private = binding["organization_id"] is None
        return httpx.Response(200, json={
            **binding,
            "state": "eligible",
            "revision": 1,
            "pending_reason": None,
            "next_actor": None,
            "next_review_at": None,
            "current": True,
            "duplicate_review": "clear",
            **({
                "proof_listing_id": binding["listing_id"],
                "proof_watch_id": binding["watch_id"],
                "proof_identity_digest": binding["identity_digest"],
                "proof_revision": 1,
                "code_issued_at": now,
                "proof_submitted_at": now,
                "single_use_code_consumed": True,
                "reviewed": True,
            } if private else {}),
        })

    api.app.state.catalog_clients["identity"] = DependencyClient(
        "identity", "http://identity", transport=httpx.MockTransport(answer), failure_threshold=50
    )


def demo_stock(api, tmp_path, monkeypatch, items):
    """Write a one-photo demonstration folder and route the seed's Catalog, Pricing and Auction calls."""
    allow_publication(api)
    content = image()
    root = tmp_path / "demo"
    (root / "watches").mkdir(parents=True)
    asset = {
        "id": "IMG-01",
        "file": "watch.jpg",
        "author": "Fixture author",
        "license": "CC0 1.0",
        "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "source_url": "https://example.test/fixture",
        "credit": "Synthetic image fixture, CC0 1.0",
    }
    text = (
        f"Author: {asset['author']}\nSource: {asset['source_url']}\nLicense: {asset['license_url']}\nLicense name: {asset['license']}\n"
    ).encode()
    content = content[:2] + b"\xff\xfe" + (len(text) + 2).to_bytes(2, "big") + text + content[2:]
    (root / "watches/watch.jpg").write_bytes(content)
    asset["local_sha256"] = hashlib.sha256(content).hexdigest()
    (root / "images-manifest.json").write_text(json.dumps({"assets": [asset]}))
    (root / "listings.json").write_text(json.dumps({"listings": items}))
    for name, value in {
        "BT_ENVIRONMENT": "demo",
        "BT_DEMO_IMPORT_ACK": "illustrative-stock-only",
        "BT_DEMO_ROOT": str(root),
        "BT_DEMO_MANIFEST": str(root / "images-manifest.json"),
        "BT_DEMO_PRIVATE_TOKEN": "seller",
        "BT_DEMO_DEALER_TOKEN": "dealer",
        "BT_DEMO_DEALER_ORGANIZATION_ID": api.tokens["dealer"]["actor"]["organization_id"],
        "CATALOG_URL": "http://catalog-demo",
        "PRICING_URL": "http://pricing-demo",
        "AUCTION_URL": "http://auction-demo",
    }.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("BT_AUCTION_URL", raising=False)
    monkeypatch.delenv("BT_DEMO_ONLY", raising=False)
    original_client = httpx.AsyncClient
    asgi = httpx.ASGITransport(app=api.app)
    auction = {"lots": [], "requests": []}

    async def transport(request):
        if request.url.host == "pricing-demo":
            body = json.loads(request.content)
            token = request.headers["Authorization"][7:]
            value = quote_snapshot(api, {"id": body["subject_id"], "revision": body["subject_revision"]}, token, uuid4())
            price = body["price_minor"]
            buyer, seller = (price * 300 + 5000) // 10000, (price * 500 + 5000) // 10000
            value.update(price_minor=price, buyer_fee_minor=buyer, seller_commission_minor=seller,
                         seller_net_minor=price - seller, payable_minor=price + buyer)
            api.quotes["value"] = value
            return httpx.Response(200, json=value)
        if request.url.host == "auction-demo":
            auction["requests"].append(request)
            if request.method == "GET":
                listing = request.url.params["listing_id"]
                return httpx.Response(200, json={"items": [lot for lot in auction["lots"] if lot["listing_id"] == listing]})
            body = json.loads(request.content)
            lot = {"id": str(uuid4()), "listing_id": body["listing_id"], "status": "live"}
            auction["lots"].append(lot)
            return httpx.Response(200, json={"status": "succeeded", "code": "auction_opened", "auction_id": lot["id"]})
        return await asgi.handle_async_request(request)

    def client_factory(**kwargs):
        kwargs["transport"] = httpx.MockTransport(transport)
        return original_client(**kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", client_factory)
    return auction


def demo_item(number, **values):
    return {
        "id": f"DEMO-WATCH-{number:02d}",
        "seller_type": "dealer",
        "brand": "Fixture",
        "model": f"Illustrative watch {number}",
        "condition": "Synthetic demonstration condition",
        "location": "Synthetic Beirut",
        "sale_mode": "fixed-price",
        "currency": "USD",
        "price_minor": 18000,
        "image_ids": ["IMG-01"],
        "auction": None,
        **values,
    }


def demo_seed():
    return next(m for m in discover(catalog_modules()) if m.id == "L03.listings").load("fixtures.py:seed")


LIVE_LOT = {"open_lot": True, "opening_minor": 15000, "reserve_minor": 20000, "increment_minor": 1000,
            "duration_hours": 168, "max_bid_enabled": True}


async def test_demo_import_uses_publication_twice_without_duplicate_stock(api, tmp_path, monkeypatch):
    allow_publication(api)
    content = image()
    root = tmp_path / "demo"
    (root / "watches").mkdir(parents=True)
    asset = {
        "id": "IMG-01",
        "file": "watch.jpg",
        "author": "Fixture author",
        "license": "CC0 1.0",
        "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "source_url": "https://example.test/fixture",
        "local_sha256": hashlib.sha256(content).hexdigest(),
        "credit": "Synthetic image fixture, CC0 1.0",
    }
    text = (
        f"Author: {asset['author']}\nSource: {asset['source_url']}\nLicense: {asset['license_url']}\nLicense name: {asset['license']}\n"
    ).encode()
    content = content[:2] + b"\xff\xfe" + (len(text) + 2).to_bytes(2, "big") + text + content[2:]
    (root / "watches/watch.jpg").write_bytes(content)
    asset["local_sha256"] = hashlib.sha256(content).hexdigest()
    (root / "images-manifest.json").write_text(json.dumps({"assets": [asset]}))
    items = [
        {
            "id": f"DEMO-WATCH-0{i}",
            "seller_type": "private" if i % 2 else "dealer",
            "brand": "Fixture",
            "model": "Illustrative watch",
            "condition": "Synthetic demonstration condition",
            "location": "Synthetic Beirut",
            "sale_mode": "auction" if i % 2 else "fixed-price",
            "currency": "USD",
            "price_minor": 18000,
            "image_ids": ["IMG-01"],
        }
        for i in range(1, 7)
    ]
    (root / "listings.json").write_text(json.dumps({"listings": items}))
    for name, value in {
        "BT_ENVIRONMENT": "demo",
        "BT_DEMO_IMPORT_ACK": "illustrative-stock-only",
        "BT_DEMO_ROOT": str(root),
        "BT_DEMO_MANIFEST": str(root / "images-manifest.json"),
        "BT_DEMO_PRIVATE_TOKEN": "seller",
        "BT_DEMO_DEALER_TOKEN": "dealer",
        "BT_DEMO_DEALER_ORGANIZATION_ID": api.tokens["dealer"]["actor"]["organization_id"],
        "CATALOG_URL": "http://catalog-demo",
        "PRICING_URL": "http://pricing-demo",
    }.items():
        monkeypatch.setenv(name, value)
    original_client = httpx.AsyncClient
    asgi = httpx.ASGITransport(app=api.app)

    async def transport(request):
        if request.url.host == "pricing-demo":
            body = json.loads(request.content)
            assert "organization_id" not in request.url.params
            assert body["purpose"] == "purchase" and body["source"] == "sample"
            assert body["schedule_id"] == "usd-v2"
            token = request.headers["Authorization"][7:]
            value = quote_snapshot(
                api, {"id": body["subject_id"], "revision": body["subject_revision"]}, token, uuid4()
            )
            api.quotes["value"] = value
            return httpx.Response(200, json=value)
        return await asgi.handle_async_request(request)

    def client_factory(**kwargs):
        kwargs["transport"] = httpx.MockTransport(transport)
        return original_client(**kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", client_factory)
    seed = next(m for m in discover(catalog_modules()) if m.id == "L03.listings").load("fixtures.py:seed")
    first = await seed(None)
    second = await seed(None)
    assert first == second and first["count"] == 6
    asset["license"] = "CC BY 4.0"
    (root / "images-manifest.json").write_text(json.dumps({"assets": [asset]}))
    with pytest.raises(RuntimeError, match="IMG-01: changed attribution"):
        await seed(None)
    async with api.app.state.pool.acquire() as tx:
        assert await tx.fetchval("SELECT count(*) FROM catalog_listings WHERE status='published' AND is_demo") == 6
        assert await tx.fetchval("SELECT count(*) FROM catalog_publications") == 6
        for content in await tx.fetch("SELECT content FROM catalog_media_variants"):
            assert b"https://creativecommons.org/publicdomain/zero/1.0/" in content["content"]
    # A public derivative keeps authored credit but never the source serial metadata.
    async with api.app.state.pool.acquire() as tx:
        value = await tx.fetchval("SELECT content FROM catalog_media_variants WHERE variant='detail' LIMIT 1")
        assert b"private serial" not in value and b"Fixture author" in value


async def test_demo_quote_receipts_are_stable_but_do_not_pin_expired_or_stale_terms():
    seed = next(m for m in discover(catalog_modules()) if m.id == "L03.listings").load("fixtures.py:seed")
    operation = seed.__globals__["quote_operation"]
    key = operation("DEMO-WATCH-01", 2, 6000)
    assert 8 <= len(key) <= 128 and all(c.isalnum() or c in "-_" for c in key)
    assert operation("DEMO-WATCH-01", 2, 6000) == operation("DEMO-WATCH-01", 2, 6599)
    assert operation("DEMO-WATCH-01", 2, 6000) != operation("DEMO-WATCH-01", 2, 6600)
    assert operation("DEMO-WATCH-01", 2, 6000) != operation("DEMO-WATCH-01", 3, 6000)


async def test_demo_guard_missing_license_and_real_draft_preserved(api, tmp_path, monkeypatch):
    seed = next(m for m in discover(catalog_modules()) if m.id == "L03.listings").load("fixtures.py:seed")
    monkeypatch.setenv("BT_ENVIRONMENT", "production")
    with pytest.raises(RuntimeError, match="guard"):
        await seed(None)
    real = await draft(api)
    root = tmp_path / "bad-demo"
    root.mkdir()
    (root / "images-manifest.json").write_text(json.dumps({"assets": [{"id": "IMG-BAD"}]}))
    (root / "listings.json").write_text(json.dumps({"listings": []}))
    monkeypatch.setenv("BT_ENVIRONMENT", "demo")
    monkeypatch.setenv("BT_DEMO_IMPORT_ACK", "illustrative-stock-only")
    monkeypatch.setenv("BT_DEMO_ROOT", str(root))
    with pytest.raises(RuntimeError, match="IMG-BAD: missing attribution"):
        await seed(None)
    response = await api.client.get(f"/v1/seller/listings/{real['id']}", headers=headers())
    assert response.status_code == 200 and not response.json()["is_demo"]


def test_sample_keys_run_from_one_to_ninety_nine_with_two_digits():
    for key in ("DEMO-WATCH-01", "DEMO-WATCH-06", "DEMO-WATCH-07", "DEMO-WATCH-08", "DEMO-WATCH-10", "DEMO-WATCH-99"):
        assert CreateDraft.model_validate({"demo_key": key}).demo_key == key
    for key in ("DEMO-WATCH-00", "DEMO-WATCH-100", "DEMO-WATCH-7", "DEMO-WATCH-1A", "demo-watch-07"):
        with pytest.raises(ValidationError):
            CreateDraft.model_validate({"demo_key": key})


def test_a_story_runs_own_sample_keys_are_accepted_as_a_demo_key():
    """The Lab's story run asks for its four watches under its own name in front of the shared sample key, and
    the create-listing request must take them (the demo's 503 on Start the story came from refusing them)."""
    for key in ("run-0a1b2c3d-DEMO-WATCH-08", "run-9f8e7d6c-DEMO-WATCH-11"):
        assert CreateDraft.model_validate({"demo_key": key}).demo_key == key
    for key in ("run-0a1b2c3-DEMO-WATCH-08", "run-0A1B2C3D-DEMO-WATCH-08", "run-0a1b2c3d-DEMO-WATCH-00",
                "run-0a1b2c3d-DEMO-WATCH-100", "xrun-0a1b2c3d-DEMO-WATCH-08", "run-0a1b2c3d-demo-watch-08"):
        with pytest.raises(ValidationError):
            CreateDraft.model_validate({"demo_key": key})


async def test_demo_import_publishes_an_offer_only_listing(api, tmp_path, monkeypatch):
    demo_stock(api, tmp_path, monkeypatch, [demo_item(7, sale_mode="offer", price_minor=230000)])
    result = await demo_seed()(None)
    assert result["count"] == 1
    async with api.app.state.pool.acquire() as tx:
        row = await tx.fetchrow("SELECT status, facts, demo_key FROM catalog_listings WHERE is_demo")
    assert row["status"] == "published" and row["demo_key"] == "DEMO-WATCH-07"
    assert json.loads(row["facts"])["sale_mode"] == "offer"
    assert [value["sale_mode"] for _, value in api.calls] == ["seller_base"]


async def test_demo_import_opens_one_lot_for_its_auction_listing_with_a_fixed_key(api, tmp_path, monkeypatch):
    auction = demo_stock(api, tmp_path, monkeypatch, [
        demo_item(7, sale_mode="offer"),
        demo_item(8, sale_mode="auction", price_minor=15000, auction=LIVE_LOT),
        demo_item(9, sale_mode="auction"),
    ])
    seed = demo_seed()
    first = await seed(None)
    opened = [request for request in auction["requests"] if request.method == "POST"]
    assert len(opened) == 1
    request = opened[0]
    body = json.loads(request.content)
    assert request.headers["Idempotency-Key"] == "DEMO-WATCH-08:auction"
    assert request.url.params["organization_id"] == api.tokens["dealer"]["actor"]["organization_id"]
    assert request.headers["Authorization"] == "Bearer dealer"
    assert body["listing_id"] == first["published_listing_ids"][1]
    assert {key: body[key] for key in ("currency", "opening_minor", "reserve_minor", "increment_bands")} == {
        "currency": "USD", "opening_minor": 15000, "reserve_minor": 20000,
        "increment_bands": [{"from_minor": 0, "step_minor": 1000}],
    }
    starts, ends = datetime.fromisoformat(body["starts_at"]), datetime.fromisoformat(body["ends_at"])
    assert ends - starts == timedelta(hours=168)
    assert abs(datetime.now(timezone.utc) - starts) < timedelta(minutes=5)
    # A repeat import finds the open lot and never asks for a second one.
    second = await seed(None)
    assert second == first
    assert [request.method for request in auction["requests"]] == ["GET", "POST", "GET"]
    assert len(auction["lots"]) == 1


async def test_demo_import_writes_only_the_listings_it_is_told_to(api, tmp_path, monkeypatch):
    demo_stock(api, tmp_path, monkeypatch, [demo_item(6), demo_item(7, sale_mode="offer")])
    monkeypatch.setenv("BT_DEMO_ONLY", "DEMO-WATCH-09")
    with pytest.raises(RuntimeError, match="BT_DEMO_ONLY"):
        await demo_seed()(None)
    monkeypatch.setenv("BT_DEMO_ONLY", "DEMO-WATCH-07,DEMO-WATCH-07")
    with pytest.raises(RuntimeError, match="BT_DEMO_ONLY"):
        await demo_seed()(None)
    async with api.app.state.pool.acquire() as tx:
        assert await tx.fetchval("SELECT count(*) FROM catalog_listings") == 0
    monkeypatch.setenv("BT_DEMO_ONLY", " DEMO-WATCH-07 ")
    assert (await demo_seed()(None))["count"] == 1
    async with api.app.state.pool.acquire() as tx:
        assert [row["demo_key"] for row in await tx.fetch("SELECT demo_key FROM catalog_listings")] == ["DEMO-WATCH-07"]


@pytest.mark.parametrize("lot", [
    {**LIVE_LOT, "reserve_minor": 14000},
    {**LIVE_LOT, "duration_hours": 24 * 91},
    {**LIVE_LOT, "duration_hours": "168"},
    {key: value for key, value in LIVE_LOT.items() if key != "opening_minor"},
])
async def test_demo_import_refuses_invalid_lot_rules_before_any_write(api, tmp_path, monkeypatch, lot):
    demo_stock(api, tmp_path, monkeypatch, [demo_item(7), demo_item(8, sale_mode="auction", auction=lot)])
    with pytest.raises(RuntimeError, match="DEMO-WATCH-08: invalid auction lot rules"):
        await demo_seed()(None)
    async with api.app.state.pool.acquire() as tx:
        assert await tx.fetchval("SELECT count(*) FROM catalog_listings") == 0


async def test_demo_import_opens_no_lot_for_a_listing_that_is_not_an_auction(api, tmp_path, monkeypatch):
    demo_stock(api, tmp_path, monkeypatch, [demo_item(8, sale_mode="offer", auction=LIVE_LOT)])
    with pytest.raises(RuntimeError, match="DEMO-WATCH-08: invalid auction lot rules"):
        await demo_seed()(None)
