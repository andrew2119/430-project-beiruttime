"""A business member with no personal selling approval sells for their business."""

from uuid import UUID, uuid4

import pytest

from .test_listing_lifecycle import draft, headers, photo, publish, quote_snapshot

pytestmark = pytest.mark.asyncio


def member(api, *organizations, personal=False):
    """A signed-in person whose Identity grants name these businesses and no business selected."""
    grants = [{"organization_id": str(organization), "roles": ["dealer"],
               "permissions": ["business.stock.write", "identity.listings.publish"]} for organization in organizations]
    name = f"member-{uuid4().hex[:8]}"
    api.tokens[name] = {
        "actor": {"subject_id": str(uuid4()), "session_id": name},
        "roles": ["buyer", "dealer"] + (["private_seller"] if personal else []),
        "permissions": ["identity.listings.publish"] if personal else [],
        "organizations": [str(organization) for organization in organizations],
        "organization_grants": grants,
    }
    return name


def business(api):
    return UUID(api.tokens["dealer"]["organizations"][0])


async def seller_of(api, row):
    async with api.app.state.pool.acquire() as tx:
        return await tx.fetchval("SELECT organization_id FROM catalog_listings WHERE id=$1", UUID(row["id"]))


async def test_the_dealer_owner_publishes_and_reads_withdrawals_without_naming_the_business(api):
    owner = member(api, business(api))
    row = await draft(api, owner)
    assert row["seller_type"] == "dealer" and await seller_of(api, row) == business(api)
    row = (await photo(api, row, owner))["listing"]
    api.quotes["value"] = quote_snapshot(api, row, owner)
    published = await publish(api, row, token=owner)
    assert published.status_code == 200, published.text
    assert api.calls[-1][1]["organization_id"] == str(business(api))
    listings = await api.client.get("/v1/seller/listings", headers=headers(owner))
    assert listings.status_code == 200 and [item["id"] for item in listings.json()["items"]] == [row["id"]]
    withdrawals = await api.client.get("/v1/me/withdrawals", headers=headers(owner))
    assert withdrawals.status_code == 200, withdrawals.text
    assert withdrawals.json()["items"] == []


async def test_a_person_in_two_businesses_is_asked_which_business_they_sell_for(api):
    first, second = sorted([business(api), uuid4()], key=str)
    person = member(api, first, second)
    for answer in (
        await api.client.get("/v1/seller/listings", headers=headers(person)),
        await api.client.post("/v1/seller/listings", json={}, headers=headers(person)),
        await api.client.get("/v1/me/withdrawals", headers=headers(person)),
    ):
        assert answer.status_code == 409, answer.text
        error = answer.json()["error"]
        assert error["code"] == "seller_scope_required"
        assert error["details"] == {"organizations": [str(first), str(second)]}
    async with api.app.state.pool.acquire() as tx:
        owner = UUID(api.tokens[person]["actor"]["subject_id"])
        assert await tx.fetchval("SELECT count(*) FROM catalog_listings WHERE owner_subject_id=$1", owner) == 0


async def test_a_personally_approved_seller_in_a_business_still_sells_personally(api):
    seller = member(api, business(api), personal=True)
    row = await draft(api, seller)
    assert await seller_of(api, row) is None and row["seller_type"] != "dealer"


async def test_a_signed_in_person_with_no_business_still_prepares_a_personal_draft(api):
    row = await draft(api, member(api))
    assert await seller_of(api, row) is None
