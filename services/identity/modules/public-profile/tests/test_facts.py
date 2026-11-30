"""The public seller page answers from current identity records only."""
from pathlib import Path
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

pytest_plugins = ["bt_runtime.testing"]
MODULES = Path(__file__).resolve().parents[2]
PUBLISH = "ARRAY['identity.listings.publish']"


@pytest_asyncio.fixture
async def seller(database_url):
    app = create_app(Settings(database_url=database_url, service_name='identity',
                              modules_path=MODULES, service_auth_public_key=''))
    app.state.pool = await db.create_pool(database_url)

    async def account(name):
        identifier = uuid4()
        await app.state.pool.execute(
            "INSERT INTO identity_accounts(id,email,display_name,password_hash) VALUES($1,$2,$3,'test-password-hash')",
            identifier, f'{identifier.hex}@example.test', name)
        return identifier

    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        async def read(identifier):
            return await client.get(f'/v1/public-profiles/{identifier}?operation_id=read-1')
        yield app.state.pool, account, read
    await app.state.pool.close()


async def business(pool, account, kind):
    identifier = uuid4()
    await pool.execute(
        "INSERT INTO l02_businesses(id,legal_name,public_name,kind,capabilities,assurance_reference,created_by) "
        "VALUES($1,'Private Legal Name',$2,$3,ARRAY['business.stock.write'],'private-reference',$4)",
        identifier, 'Cedar Watches', kind, account)
    await pool.execute(
        f"INSERT INTO identity_access_grants(id,subject_id,organization_id,role,permissions) VALUES($1,$2,$3,$4,{PUBLISH})",
        uuid4(), account, identifier, kind)
    return identifier


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['dealer', 'brand'])
async def test_business_seller_shows_public_facts_only(seller, kind):
    pool, account, read = seller
    owner = await account('Private Owner')
    await business(pool, owner, kind)
    response = await read(owner)
    assert response.status_code == 200
    body = response.json()
    assert body['identity']['name'] == 'Cedar Watches'
    assert body['identity']['kind'] == kind
    assert body['identity']['verification'] == f'{kind}_business_verified'
    assert body['identity']['member_since'].endswith('+00:00')
    assert body['sales'] == {'state': 'unavailable', 'released_count': None}
    assert body['reviews'] == {'state': 'unavailable', 'distribution': None}
    for secret in ('Private Legal Name', 'private-reference', 'Private Owner', '@example.test'):
        assert secret not in response.text


@pytest.mark.asyncio
@pytest.mark.parametrize('change', [
    "UPDATE l02_businesses SET state='revoked'",
    "UPDATE identity_access_grants SET revoked_at=now()",
    "UPDATE identity_access_grants SET permissions='{}'",
    "UPDATE identity_accounts SET status='suspended'",
])
async def test_withdrawn_business_seller_is_hidden(seller, change):
    pool, account, read = seller
    owner = await account('Private Owner')
    await business(pool, owner, 'dealer')
    await pool.execute(change)
    response = await read(owner)
    assert response.status_code == 403
    assert response.json()['identity'] is None


@pytest.mark.asyncio
async def test_private_seller_is_never_named(seller):
    pool, account, read = seller
    person = await account('Nadia Haddad')
    assert (await read(person)).status_code == 403
    await pool.execute(
        "INSERT INTO identity_private_applications(id,subject_id,revision,status,identity_name,contact,payout_reference) "
        "VALUES($1,$2,1,'approved','Nadia Legal','nadia-contact','DEMO-test')", uuid4(), person)
    assert (await read(person)).status_code == 403
    await pool.execute(
        f"INSERT INTO identity_access_grants(id,subject_id,role,permissions) VALUES($1,$2,'private_seller',{PUBLISH})",
        uuid4(), person)
    response = await read(person)
    assert response.status_code == 200
    assert response.json()['identity']['name'] == 'Private seller'
    assert response.json()['identity']['kind'] == 'private'
    assert 'Nadia' not in response.text and 'nadia-contact' not in response.text
    await pool.execute("UPDATE identity_private_applications SET status='suspended'")
    assert (await read(person)).status_code == 403


@pytest.mark.asyncio
async def test_unknown_or_ambiguous_seller_gets_no_identity(seller):
    pool, account, read = seller
    assert (await read(uuid4())).status_code == 403
    assert (await read('not-an-account')).status_code == 403
    owner = await account('Private Owner')
    await business(pool, owner, 'dealer')
    await business(pool, owner, 'brand')
    assert (await read(owner)).status_code == 503
