from uuid import UUID, uuid4
import pytest
from conftest import PERMISSIONS
from test_identity_modules import business, key

OWNER = ["business.records.read", "business.staff.manage", "business.stock.write"]
COLLEAGUE = ["business.records.read", "business.stock.write"]


async def onboard(client, state):
    """A dealer whose applicant is the owner and whose reviewer is an ordinary colleague."""
    identity = (
        await client.post("/v1/businesses", json=business("dealer"), headers=key())
    ).json()["id"]
    for subject, capabilities in (("applicant", OWNER), ("reviewer", COLLEAGUE)):
        response = await client.post(
            "/v1/memberships",
            json={
                "business_id": identity,
                "subject_id": str(state[subject]),
                "capabilities": capabilities,
                "intervention_scope": "Own business only",
                "reason": "Sample business staff",
            },
            headers=key(),
        )
        assert response.status_code == 200, response.text
    return identity


def act_as(state, subject):
    state["actor"], state["permissions"] = state[subject], []


def command(state, identity, workspace, subject, kind, *, revision=0, permissions=()):
    return {
        "schema_version": "identity.business.v2",
        "operation_id": str(uuid4()),
        "actor_id": str(state["actor"]),
        "subject_id": str(subject),
        "organization_id": identity,
        "expected_revision": revision,
        "kind": kind,
        "permissions": list(permissions),
        "ceiling_revision": workspace["ceiling_revision"],
        "reason": "Sample staff change",
    }


async def staff(client, identity):
    return await client.get(f"/v2/business-staff/workspaces/{identity}?page=1&page_size=25")


@pytest.mark.asyncio
async def test_member_reads_own_businesses_with_names_and_role_and_non_member_reads_none(api):
    client, state, _, _ = api
    identity = await onboard(client, state)
    for subject, role, capabilities in (("applicant", "owner", OWNER), ("reviewer", "colleague", COLLEAGUE)):
        act_as(state, subject)
        response = await client.get("/v2/businesses/mine")
        assert response.status_code == 200, response.text
        assert response.json() == {
            "items": [{
                "id": identity, "name": "Sample Cedar Watches", "kind": "dealer",
                "role": role, "capabilities": capabilities,
            }],
            "total": 1,
        }
    act_as(state, "outsider")
    response = await client.get("/v2/businesses/mine")
    assert response.status_code == 200, response.text
    assert response.json() == {"items": [], "total": 0}


@pytest.mark.asyncio
async def test_colleague_cannot_change_staff_and_owner_can(api):
    client, state, pool, _ = api
    identity = await onboard(client, state)
    act_as(state, "applicant")
    workspace = (await staff(client, identity)).json()
    act_as(state, "reviewer")
    assert (await staff(client, identity)).status_code == 403
    refused = await client.post(
        "/v2/business-staff/commands",
        json=command(state, identity, workspace, state["outsider"], "grant", permissions=COLLEAGUE),
        headers=key(),
    )
    assert refused.status_code == 403, refused.text
    async with pool.acquire() as tx:
        assert await tx.fetchval(
            "SELECT count(*) FROM l02_memberships WHERE subject_id=$1", state["outsider"]) == 0
    act_as(state, "applicant")
    granted = await client.post(
        "/v2/business-staff/commands",
        json=command(state, identity, workspace, state["outsider"], "grant", permissions=COLLEAGUE),
        headers=key(),
    )
    assert granted.status_code == 200, granted.text
    assert granted.json()["state"] == "active"


@pytest.mark.asyncio
async def test_owner_lists_invites_and_removes_colleague_and_colleague_is_refused(api):
    client, state, pool, _ = api
    identity = await onboard(client, state)
    act_as(state, "applicant")
    listed = await staff(client, identity)
    assert listed.status_code == 200, listed.text
    workspace = listed.json()
    assert workspace["can_manage"] is True and workspace["actor_id"] == str(state["applicant"])
    assert workspace["total"] == 2 and workspace["responsibilities_current"] is True
    members = {item["subject_id"]: item for item in workspace["items"]}
    assert members[str(state["reviewer"])]["ordinary"] is True
    assert members[str(state["applicant"])]["ordinary"] is False
    invited = await client.post(
        "/v2/business-staff/commands",
        json=command(state, identity, workspace, state["outsider"], "grant", permissions=COLLEAGUE),
        headers=key(),
    )
    assert invited.status_code == 200, invited.text
    assert (invited.json()["operation_state"], invited.json()["revision"]) == ("committed", 1)
    removed = await client.post(
        "/v2/business-staff/commands",
        json=command(state, identity, workspace, state["outsider"], "remove", revision=1),
        headers=key(),
    )
    assert removed.status_code == 200, removed.text
    assert (removed.json()["state"], removed.json()["revision"]) == ("revoked", 2)
    async with pool.acquire() as tx:
        assert await tx.fetchval(
            "SELECT count(*) FROM identity_access_grants WHERE subject_id=$1 AND organization_id=$2 AND revoked_at IS NULL",
            state["outsider"], UUID(identity)) == 0
    # The last owner can never be removed: an owner cannot change their own or another owner's access.
    own = await client.post(
        "/v2/business-staff/commands",
        json=command(state, identity, workspace, state["applicant"], "remove", revision=1),
        headers=key(),
    )
    assert (own.status_code, own.json()["error"]["code"]) == (403, "self_intervention_denied")
    async with pool.acquire() as tx:
        await tx.execute(
            "UPDATE l02_memberships SET capabilities=$2 WHERE business_id=$1 AND subject_id=$3",
            UUID(identity), OWNER, state["reviewer"])
    other = await client.post(
        "/v2/business-staff/commands",
        json=command(state, identity, workspace, state["reviewer"], "remove", revision=1),
        headers=key(),
    )
    assert (other.status_code, other.json()["error"]["code"]) == (403, "privileged_membership_denied")
    async with pool.acquire() as tx:
        assert await tx.fetchval(
            "SELECT count(*) FROM l02_memberships WHERE business_id=$1 AND state='active' AND $2=ANY(capabilities)",
            UUID(identity), "business.staff.manage") == 2
    act_as(state, "outsider")
    assert (await staff(client, identity)).status_code == 403


@pytest.mark.asyncio
async def test_staff_change_outcome_reads_completed(api):
    client, state, _, _ = api
    operator = state["actor"]
    identity = await onboard(client, state)
    act_as(state, "applicant")
    workspace = (await staff(client, identity)).json()
    body = command(state, identity, workspace, state["outsider"], "grant", permissions=COLLEAGUE)
    first = await client.post("/v2/business-staff/commands", json=body, headers=key())
    assert first.status_code == 200, first.text
    outcome = await client.get(f"/v2/business-operations/{body['operation_id']}")
    assert outcome.status_code == 200, outcome.text
    assert outcome.json() == first.json()
    assert (outcome.json()["operation_id"], outcome.json()["operation_state"]) == (body["operation_id"], "committed")
    assert (await client.post("/v2/business-staff/commands", json=body, headers=key())).json() == first.json()
    reused = await client.post(
        "/v2/business-staff/commands", json={**body, "reason": "A different change"}, headers=key())
    assert (reused.status_code, reused.json()["error"]["code"]) == (409, "operation_conflict")
    missing = await client.get(f"/v2/business-operations/{uuid4()}")
    assert missing.status_code == 404
    act_as(state, "reviewer")
    assert (await client.get(f"/v2/business-operations/{body['operation_id']}")).status_code == 404
    state["actor"], state["permissions"] = operator, PERMISSIONS.copy()
    assert (await client.get(f"/v2/business-operations/{body['operation_id']}")).json() == first.json()
