"""An owner sees colleagues by name and finds a new colleague by the whole email address they verified."""

from datetime import datetime, timezone
import pytest
from test_business_staff import act_as, onboard, staff
from test_identity_modules import key


async def name(pool, state, subject, display_name):
    async with pool.acquire() as tx:
        await tx.execute(
            "UPDATE identity_accounts SET display_name=$2 WHERE id=$1", state[subject], display_name)


async def contact(pool, state, subject, email, *, verified=True):
    async with pool.acquire() as tx:
        await tx.execute(
            """INSERT INTO l02_contacts(subject_id,email,email_verified_at) VALUES($1,$2,$3)
            ON CONFLICT(subject_id) DO UPDATE SET email=excluded.email,email_verified_at=excluded.email_verified_at""",
            state[subject], email, datetime.now(timezone.utc) if verified else None)


async def find(client, identity, email):
    return await client.post(
        f"/v2/business-staff/workspaces/{identity}/people", json={"email": email}, headers=key())


@pytest.mark.asyncio
async def test_owner_sees_each_colleague_by_name_and_email(api):
    client, state, pool, _ = api
    identity = await onboard(client, state)
    await name(pool, state, "applicant", "Sample Owner Rima")
    await name(pool, state, "reviewer", "Sample Colleague Karim")
    await name(pool, state, "outsider", "Sample Stranger Lina")
    await contact(pool, state, "applicant", "rima@example.test")
    await contact(pool, state, "reviewer", "karim@example.test", verified=False)
    act_as(state, "applicant")
    listed = await staff(client, identity)
    assert listed.status_code == 200, listed.text
    members = {item["subject_id"]: item for item in listed.json()["items"]}
    assert set(members) == {str(state["applicant"]), str(state["reviewer"])}
    # Only an address the colleague verified is shown; an unverified one stays private.
    for subject, display_name, email in (("applicant", "Sample Owner Rima", "rima@example.test"),
                                         ("reviewer", "Sample Colleague Karim", None)):
        assert members[str(state[subject])]["display_name"] == display_name
        assert members[str(state[subject])]["email"] == email
    assert "karim@example.test" not in listed.text
    assert "Sample Stranger Lina" not in listed.text
    assert str(state["outsider"]) not in listed.text
    act_as(state, "reviewer")
    refused = await staff(client, identity)
    assert refused.status_code == 403
    assert "Sample Owner Rima" not in refused.text


@pytest.mark.asyncio
async def test_owner_finds_a_person_only_by_the_whole_email_address_they_verified(api):
    client, state, pool, _ = api
    identity = await onboard(client, state)
    await name(pool, state, "outsider", "Sample Stranger Lina")
    await name(pool, state, "reviewer", "Sample Colleague Karim")
    address = "lina@example.test"
    await contact(pool, state, "outsider", address)
    await contact(pool, state, "reviewer", "karim@example.test", verified=False)
    act_as(state, "applicant")
    lina = {"id": str(state["outsider"]), "display_name": "Sample Stranger Lina", "membership": None}
    found = await find(client, identity, "  " + address.upper() + " ")
    assert found.status_code == 200, found.text
    assert found.json() == {"items": [lina]}
    # Partial, unverified and sign-in-only addresses all get the same empty answer.
    for attempt in (address[:-1], address[1:], str(state["outsider"]), "%@example.test", "nobody@example.test",
                    "karim@example.test", str(state["outsider"]) + "@example.test"):
        response = await find(client, identity, attempt)
        assert response.status_code == 200, attempt
        assert response.json() == {"items": []}, attempt
    # Two people who verified one address are both offered, by name.
    await contact(pool, state, "reviewer", address)
    shared = await find(client, identity, address)
    assert shared.json() == {"items": [{"id": str(state["reviewer"]), "display_name": "Sample Colleague Karim",
                                        "membership": {"state": "active", "ordinary": True}}, lina]}
    async with pool.acquire() as tx:
        await tx.execute("UPDATE identity_accounts SET status='suspended' WHERE id=ANY($1::uuid[])",
                         [state["outsider"], state["reviewer"]])
    suspended = await find(client, identity, address)
    assert suspended.status_code == 200
    assert suspended.json() == {"items": []}


@pytest.mark.asyncio
async def test_only_a_current_owner_can_find_a_person_by_email(api):
    client, state, _, _ = api
    identity = await onboard(client, state)
    address = str(state["outsider"]) + "@example.test"
    for subject in ("reviewer", "outsider"):
        act_as(state, subject)
        response = await find(client, identity, address)
        assert response.status_code == 403, response.text
        assert str(state["outsider"]) not in response.text


@pytest.mark.asyncio
async def test_finding_people_by_email_is_rate_limited_for_each_owner(api):
    client, state, _, _ = api
    identity = await onboard(client, state)
    act_as(state, "applicant")
    for attempt in range(12):
        response = await find(client, identity, f"sample-{attempt}@example.test")
        assert response.json() == {"items": []}, response.text
    limited = await find(client, identity, str(state["outsider"]) + "@example.test")
    assert limited.status_code == 429, limited.text
    assert limited.json()["error"]["code"] == "try_later"
