from uuid import uuid4

import pytest

from .test_listing_lifecycle import draft, headers

pytestmark = pytest.mark.asyncio
PATH = "/v1/operator/possession-listings"


def reviewer(api, permissions):
    api.tokens["reviewer"] = {
        "actor": {"subject_id": str(uuid4()), "session_id": "s9"},
        "roles": ["operator"],
        "permissions": permissions,
    }


async def test_possession_desk_reads_private_listing_titles_only(api):
    private = await draft(api)
    business = await draft(api, "dealer")
    reviewer(api, ["identity.private-seller.review"])
    ids = ",".join([private["id"], business["id"], str(uuid4())])
    answer = await api.client.get(PATH, params={"ids": ids}, headers=headers("reviewer"))
    assert answer.status_code == 200, answer.text
    assert answer.json() == {
        "items": [
            {
                "id": private["id"],
                "revision": private["revision"],
                "status": "draft",
                "watch_id": private["physical_watch_id"],
                "brand": "Seiko",
                "model": "5 Automatic",
                "reference": "SNK-809",
            }
        ]
    }


async def test_possession_desk_titles_need_a_review_permission(api):
    row = await draft(api)
    for token in ("seller", "dealer"):
        denied = await api.client.get(PATH, params={"ids": row["id"]}, headers=headers(token))
        assert denied.status_code == 403
    reviewer(api, ["identity.private-seller.assign"])
    assert (await api.client.get(PATH, params={"ids": row["id"]}, headers=headers("reviewer"))).status_code == 200
    for ids in ("not-a-listing", ",".join(str(uuid4()) for _ in range(51))):
        invalid = await api.client.get(PATH, params={"ids": ids}, headers=headers("reviewer"))
        assert invalid.status_code == 422 and invalid.json()["error"]["code"] == "invalid_listing"
