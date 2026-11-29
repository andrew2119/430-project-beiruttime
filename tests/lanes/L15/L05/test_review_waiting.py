"""Publishing a listing that waits for a person's review is a known state, not an outage."""
import json
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from modules.listings import eligibility, routes

ROOT = Path(__file__).resolve().parents[4]
FIXTURES = json.loads((ROOT / "packages/contracts-catalog/listings/fixtures/eligibility-v1.json").read_text())
LISTING = UUID("00000000-0000-4000-8000-000000000001")
OWNER = UUID("00000000-0000-4000-8000-000000000003")
FACTS = dict(brand="Sample", model="Watch", reference="Reference", year=2020, condition="Declared wear",
             location="Beirut", price_minor=500000, component_wear={"case": "Light wear"}, modified=False,
             ownership_confirmed=True)


def publication_app(monkeypatch, tmp_path, identity_answer):
    row = dict(id=LISTING, physical_watch_id=UUID("00000000-0000-4000-8000-000000000002"),
               owner_subject_id=OWNER, organization_id=None, revision=1, facts=FACTS, status="draft",
               is_hidden=False, photo_ids=[UUID("00000000-0000-4000-8000-000000000004")], fee_snapshot=None)

    class Connection:
        async def fetchrow(self, sql, *args):
            return row if "FROM catalog_listings" in sql else None

    @asynccontextmanager
    async def acquire():
        yield Connection()

    async def principal(_):
        return SimpleNamespace(actor=SimpleNamespace(subject_id=OWNER, organization_id=None))

    async def quote(*args, **kwargs):
        return {}

    async def identity(request, service, method, path, *, headers, json):
        assert (service, method, path) == ("identity", "POST", "/internal/v1/listing-eligibility/validate")
        return identity_answer(json)

    def unexpected_write(*args, **kwargs):
        pytest.fail("A publication waiting for review must not prepare a new operation")

    monkeypatch.setattr(routes, "principal", principal)
    monkeypatch.setattr(routes, "seller_scope", lambda *args: None)
    monkeypatch.setattr(routes, "assert_owner", lambda actual, actor: None)
    monkeypatch.setattr(routes, "upstream", quote)
    monkeypatch.setattr(routes, "unit_of_work", unexpected_write)
    monkeypatch.setattr(eligibility, "service_request", identity)
    app = create_app(Settings(service_name="catalog", database_url="postgresql://unused/unused", modules_path=tmp_path))
    app.state.pool = SimpleNamespace(acquire=acquire)
    app.add_api_route("/v1/seller/listings/{listing_id}/publish", routes.publish, methods=["POST"])
    return app


async def publish(app):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://catalog") as client:
        return await client.post(f"/v1/seller/listings/{LISTING}/publish",
                                 headers={"If-Match": '"1"', "Idempotency-Key": "publication-001"},
                                 json={"fee_quote_id": "00000000-0000-4000-8000-000000000005",
                                       "rules_version": "usd-v2"})


def waiting(binding):
    return {**FIXTURES["pending"], **binding}


@pytest.mark.asyncio
async def test_publishing_a_listing_waiting_for_possession_review_answers_409_with_next_step(monkeypatch, tmp_path):
    response = await publish(publication_app(monkeypatch, tmp_path, waiting))
    assert response.status_code == 409
    error = response.json()["error"]
    assert error["code"] == "publication_review_pending"
    assert "Retry" not in error["message"]
    assert {name: error["details"][name] for name in ("pending_reason", "next_actor", "next_review_at")} == {
        "pending_reason": FIXTURES["pending"]["pending_reason"],
        "next_actor": FIXTURES["pending"]["next_actor"],
        "next_review_at": FIXTURES["pending"]["next_review_at"],
    }
    assert error["details"]["subject_id"] == str(LISTING)


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", [
    lambda binding: {"state": "pending"},
    lambda binding: {**FIXTURES["success"], **binding, "current": False},
    lambda binding: {**FIXTURES["success"], **binding, "duplicate_review": "required"},
])
async def test_an_unconfirmed_review_answer_stays_a_503_outage(monkeypatch, tmp_path, answer):
    response = await publish(publication_app(monkeypatch, tmp_path, answer))
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "publication_review_pending"


def changed_binding(binding):
    # Identity's answer the first time it sees a new binding for the listing: nothing was denied.
    return {**FIXTURES["denied"], **binding, "duplicate_review": "required"}


@pytest.mark.asyncio
async def test_a_changed_listing_binding_is_not_a_review_denial(monkeypatch, tmp_path):
    response = await publish(publication_app(monkeypatch, tmp_path, changed_binding))
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "publication_review_pending"


@pytest.mark.asyncio
async def test_a_changed_listing_binding_leaves_the_retained_publication_alone(monkeypatch, tmp_path):
    publication_app(monkeypatch, tmp_path, changed_binding)

    async def no_settlement(*args, **kwargs):
        pytest.fail("A changed binding must not abort the retained publication")

    monkeypatch.setattr(routes, "settle_publication_review", no_settlement)
    row = dict(id=LISTING, physical_watch_id=UUID("00000000-0000-4000-8000-000000000002"), organization_id=None,
               revision=1, facts=FACTS)
    operation = {"id": UUID("00000000-0000-4000-8000-000000000006"), "base_revision": 1}
    person = SimpleNamespace(actor=SimpleNamespace(subject_id=OWNER, organization_id=None))
    request = SimpleNamespace(state=SimpleNamespace(), app=SimpleNamespace(state=SimpleNamespace(pool=None)))
    with pytest.raises(routes.PublicError) as raised:
        await routes.publication_review(request, row, operation, person)
    assert (raised.value.status, raised.value.code) == (503, "publication_review_pending")
