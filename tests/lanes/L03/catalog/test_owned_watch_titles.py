"""A buyer can name the watches they bought, even once the listing is no longer on sale."""

from uuid import UUID, uuid4

import pytest

from .test_listing_lifecycle import draft, facts, headers

pytestmark = pytest.mark.asyncio
PATH = "/v1/buyer/owned-watch-titles"


def bought(api, row, token="other"):
    api.order_rows.append(
        {
            "id": str(uuid4()),
            "watch_id": row["physical_watch_id"],
            "buyer_id": api.tokens[token]["actor"]["subject_id"],
            "seller_id": api.tokens["seller"]["actor"]["subject_id"],
            "state": "released",
        }
    )


async def test_buyer_reads_titles_of_bought_listings_only(api):
    mine = await draft(api)
    sold = await draft(api, value={**facts(), "brand": "Casio", "model": "F-91W", "reference": "F-91W-1"})
    not_mine = await draft(api, value={**facts(), "brand": "Omega", "model": "Speedmaster", "reference": "311"})
    bought(api, mine)
    bought(api, sold)
    # The sold listing is taken off sale; its facts stay in Catalog.
    async with api.app.state.pool.acquire() as tx:
        await tx.execute("UPDATE catalog_listings SET is_hidden=true WHERE id=$1", UUID(sold["id"]))
    ids = ",".join([mine["id"], sold["id"], not_mine["id"], str(uuid4())])
    answer = await api.client.get(PATH, params={"ids": ids}, headers=headers("other"))
    assert answer.status_code == 200, answer.text
    assert sorted(answer.json()["items"], key=lambda item: item["id"]) == sorted(
        [
            {"id": mine["id"], "brand": "Seiko", "model": "5 Automatic", "reference": "SNK-809"},
            {"id": sold["id"], "brand": "Casio", "model": "F-91W", "reference": "F-91W-1"},
        ],
        key=lambda item: item["id"],
    )
    # Someone who bought nothing gets an empty answer, not a refusal that would confirm a listing exists.
    nothing = await api.client.get(PATH, params={"ids": ids}, headers=headers("seller"))
    assert nothing.status_code == 200 and nothing.json() == {"items": []}


async def test_owned_titles_reject_bad_asks(api):
    for ids in ("not-a-listing", ",".join(str(uuid4()) for _ in range(51))):
        invalid = await api.client.get(PATH, params={"ids": ids}, headers=headers("other"))
        assert invalid.status_code == 422 and invalid.json()["error"]["code"] == "invalid_listing"
    assert (await api.client.get(PATH, params={"ids": str(uuid4())})).status_code in (401, 403)
