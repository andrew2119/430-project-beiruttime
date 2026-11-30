"""A person an owner finds by email comes with their membership of that business only, whatever list page it is on."""

from uuid import UUID, uuid4
import pytest
from test_business_staff import OWNER, act_as, onboard, staff
from test_colleague_people import contact, find, name


async def join(pool, business_id, subject, capabilities, state="active", member_id=None):
    async with pool.acquire() as tx:
        await tx.execute(
            """INSERT INTO l02_memberships(id,business_id,subject_id,capabilities,intervention_scope,state)
            VALUES($1,$2,$3,$4,'Own business only',$5)""",
            member_id or uuid4(), business_id, subject, capabilities, state)


async def set_state(pool, identity, subject, state):
    async with pool.acquire() as tx:
        await tx.execute("UPDATE l02_memberships SET state=$3 WHERE business_id=$1 AND subject_id=$2",
                         UUID(identity), subject, state)


async def membership(client, identity, email):
    response = await find(client, identity, email)
    assert response.status_code == 200, response.text
    (item,) = response.json()["items"]
    return item["membership"]


@pytest.mark.asyncio
async def test_found_person_carries_their_membership_of_this_business_only(api):
    client, state, pool, _ = api
    identity = await onboard(client, state)
    for subject, email in (("applicant", "rima@example.test"), ("reviewer", "karim@example.test"),
                           ("outsider", "lina@example.test")):
        await name(pool, state, subject, "Sample " + subject.title())
        await contact(pool, state, subject, email)
    # A suspended owner of another business only: nothing about that membership is shown here.
    await join(pool, uuid4(), state["outsider"], OWNER, "suspended")
    act_as(state, "applicant")
    response = await find(client, identity, "lina@example.test")
    assert response.json() == {"items": [{"id": str(state["outsider"]), "display_name": "Sample Outsider",
                                          "membership": None}]}
    assert "suspended" not in response.text
    assert await membership(client, identity, "rima@example.test") == {"state": "active", "ordinary": False}
    assert await membership(client, identity, "karim@example.test") == {"state": "active", "ordinary": True}
    for changed in ("suspended", "revoked"):
        await set_state(pool, identity, state["reviewer"], changed)
        assert await membership(client, identity, "karim@example.test") == {"state": changed, "ordinary": True}
    # A co-owner keeps the owner permissions when removed, so they are still not ordinary.
    await join(pool, UUID(identity), state["outsider"], OWNER)
    assert await membership(client, identity, "lina@example.test") == {"state": "active", "ordinary": False}
    await set_state(pool, identity, state["outsider"], "revoked")
    assert await membership(client, identity, "lina@example.test") == {"state": "revoked", "ordinary": False}


@pytest.mark.asyncio
async def test_found_person_membership_does_not_depend_on_the_list_page(api):
    client, state, pool, _ = api
    identity = await onboard(client, state)
    await contact(pool, state, "reviewer", "karim@example.test")
    # Twenty-five other memberships sort first, so the colleague is listed only on page 2.
    for number in range(25):
        await join(pool, UUID(identity), uuid4(), ["business.records.read"],
                   member_id=UUID(f"00000000-0000-4000-8000-{number:012d}"))
    act_as(state, "applicant")
    listed = await staff(client, identity)
    assert listed.json()["total"] == 27
    assert str(state["reviewer"]) not in {item["subject_id"] for item in listed.json()["items"]}
    assert await membership(client, identity, "karim@example.test") == {"state": "active", "ordinary": True}


@pytest.mark.asyncio
async def test_a_colleague_still_cannot_find_people_or_see_memberships(api):
    client, state, pool, _ = api
    identity = await onboard(client, state)
    await contact(pool, state, "applicant", "rima@example.test")
    act_as(state, "reviewer")
    refused = await find(client, identity, "rima@example.test")
    assert refused.status_code == 403, refused.text
    assert "membership" not in refused.text
    assert str(state["applicant"]) not in refused.text
