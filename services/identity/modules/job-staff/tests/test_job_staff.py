"""Service operations reads exactly the current job staff of one business."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import jwt
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

pytest_plugins = ["bt_runtime.testing"]
MODULES = Path(__file__).resolve().parents[2]


@pytest_asyncio.fixture
async def staff(database_url):
    app = create_app(Settings(database_url=database_url, service_name='identity',
                              modules_path=MODULES, service_auth_public_key=''))
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    app.state.settings.service_auth_public_key = private.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    app.state.pool = await db.create_pool(database_url)

    async def account(name, status='active'):
        identifier = uuid4()
        await app.state.pool.execute(
            "INSERT INTO identity_accounts(id,email,display_name,password_hash,status) "
            "VALUES($1,$2,$3,'test-password-hash',$4)", identifier, f'{identifier.hex}@example.test', name, status)
        return identifier

    async def grant(subject, business, permissions, revoked=False):
        await app.state.pool.execute(
            "INSERT INTO identity_access_grants(id,subject_id,organization_id,role,permissions,revoked_at) "
            "VALUES($1,$2,$3,'brand',$4,CASE WHEN $5 THEN now() END)", uuid4(), subject, business, permissions, revoked)

    async def business(owner):
        identifier = uuid4()
        await app.state.pool.execute(
            "INSERT INTO l02_businesses(id,legal_name,public_name,kind,capabilities,assurance_reference,created_by) "
            "VALUES($1,'Private Legal Name','Cedar Brand','brand',ARRAY['customization'],'private-reference',$2)",
            identifier, owner)
        return identifier

    def headers(subject='service-operations', audience='identity'):
        now = datetime.now(timezone.utc)
        token = jwt.encode(dict(sub=subject, type='service', iss=app.state.settings.auth_issuer, aud=audience,
                                iat=now, exp=now + timedelta(minutes=5)), private, algorithm='RS256')
        return {'Authorization': 'Bearer ' + token}

    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        yield app.state.pool, client, account, grant, business, headers
    await app.state.pool.close()


@pytest.mark.asyncio
async def test_lists_only_current_job_staff_of_that_business(staff):
    pool, client, account, grant, business, headers = staff
    owner, member, viewer, revoked, suspended = (
        await account('Owner'), await account('Member'), await account('Viewer'),
        await account('Former'), await account('Paused', 'suspended'))
    brand, other = await business(owner), await business(owner)
    await grant(owner, brand, ['business.staff.manage', 'business.jobs.write'])
    await grant(member, brand, ['business.jobs.write'])
    await grant(viewer, brand, ['business.stock.write'])
    await grant(revoked, brand, ['business.jobs.write'], revoked=True)
    await grant(suspended, brand, ['business.jobs.write'])
    await grant(viewer, other, ['business.jobs.write'])
    response = await client.get(f'/internal/v1/businesses/{brand}/job-staff', headers=headers())
    assert response.status_code == 200
    body = response.json()
    assert body['active'] is True
    assert {item['subject_id'] for item in body['items']} == {str(owner), str(member)}
    await pool.execute("UPDATE l02_businesses SET state='revoked' WHERE id=$1", brand)
    closed = (await client.get(f'/internal/v1/businesses/{brand}/job-staff', headers=headers())).json()
    assert closed['active'] is False and closed['items'] == []
    assert (await client.get(f'/internal/v1/businesses/{uuid4()}/job-staff', headers=headers())).status_code == 404


@pytest.mark.asyncio
async def test_only_service_operations_may_read(staff):
    _, client, account, _, business, headers = staff
    brand = await business(await account('Owner'))
    path = f'/internal/v1/businesses/{brand}/job-staff'
    assert (await client.get(path)).status_code == 401
    assert (await client.get(path, headers=headers(subject='catalog'))).status_code == 403
    assert (await client.get(path, headers=headers(audience='catalog'))).status_code == 401
