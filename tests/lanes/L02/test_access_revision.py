"""An access token older than the account's current access is asked to refresh."""

from datetime import datetime, timedelta, timezone
import os
from uuid import uuid4
import jwt
import pytest
from conftest import PASSWORD
from test_identity_modules import key

PRIVILEGE = "identity.data-requests.oversight"


async def register(client):
    email = "sample-access-" + uuid4().hex + "@example.test"
    response = await client.post(
        "/v1/accounts/register",
        json={"email": email, "password": PASSWORD, "display_name": "Sample person"},
        headers=key(),
    )
    assert response.status_code == 201, response.text
    return response.json()


def bearer(session):
    return {"Authorization": "Bearer " + session["access_token"]}


async def change_privilege(client, subject, *, revoke):
    response = await client.post(
        "/v1/memberships/eligibility-privileges",
        json={
            "operation_id": str(uuid4()),
            "subject_id": subject,
            "permission": PRIVILEGE,
            "reason": "Sample privilege change",
            "revoke": revoke,
        },
    )
    assert response.status_code == 200, response.text


async def refresh(client):
    response = await client.post("/v1/accounts/refresh")
    assert response.status_code == 200, response.text
    return response.json()


async def assert_asked_to_refresh(client, session):
    for path in ("/internal/v1/principal", "/v1/accounts/me"):
        response = await client.get(path, headers=bearer(session))
        assert response.status_code == 401, response.text
        assert response.json()["error"]["code"] == "access_changed"


@pytest.mark.asyncio
async def test_revoked_privilege_asks_the_older_token_to_refresh_and_the_refresh_drops_it(api):
    client, _, _, _ = api
    person = await register(client)
    subject = person["account"]["id"]
    await change_privilege(client, subject, revoke=False)
    held = await refresh(client)
    assert PRIVILEGE in held["principal"]["permissions"]
    await change_privilege(client, subject, revoke=True)
    await assert_asked_to_refresh(client, held)
    current = await refresh(client)
    assert PRIVILEGE not in current["principal"]["permissions"]
    assert current["access_fingerprint"] != held["access_fingerprint"]
    response = await client.get("/internal/v1/principal", headers=bearer(current))
    assert response.status_code == 200, response.text
    assert PRIVILEGE not in response.json()["permissions"]


@pytest.mark.asyncio
async def test_granted_privilege_asks_the_older_token_to_refresh_and_the_refresh_carries_it(api):
    client, _, _, _ = api
    person = await register(client)
    await change_privilege(client, person["account"]["id"], revoke=False)
    await assert_asked_to_refresh(client, person)
    current = await refresh(client)
    assert PRIVILEGE in current["principal"]["permissions"]
    response = await client.get("/internal/v1/principal", headers=bearer(current))
    assert response.status_code == 200, response.text
    assert PRIVILEGE in response.json()["permissions"]


@pytest.mark.asyncio
async def test_token_without_an_access_version_is_asked_to_refresh(api):
    client, _, _, _ = api
    person = await register(client)
    claims = jwt.decode(person["access_token"], options={"verify_signature": False})
    claims.pop("access_revision", None)
    now = datetime.now(timezone.utc)
    claims.update(iat=now, exp=now + timedelta(minutes=5))
    unversioned = {"access_token": jwt.encode(claims, os.environ["BT_AUTH_PRIVATE_KEY"], algorithm="RS256")}
    await assert_asked_to_refresh(client, unversioned)
    response = await client.get("/internal/v1/principal", headers=bearer(person))
    assert response.status_code == 200, response.text
