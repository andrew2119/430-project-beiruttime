"""Which public seller page exists is one guest question that always answers, never a refusal."""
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
async def identity(database_url):
    app = create_app(Settings(database_url=database_url, service_name='identity',
                              modules_path=MODULES, service_auth_public_key=''))
    app.state.pool = await db.create_pool(database_url)

    async def account(name):
        identifier = uuid4()
        await app.state.pool.execute(
            "INSERT INTO identity_accounts(id,email,display_name,password_hash) VALUES($1,$2,$3,'test-password-hash')",
            identifier, f'{identifier.hex}@example.test', name)
        return identifier

    async def business(owner, kind='dealer'):
        identifier = uuid4()
        await app.state.pool.execute(
            "INSERT INTO l02_businesses(id,legal_name,public_name,kind,capabilities,assurance_reference,created_by) "
            "VALUES($1,'Private Legal Name','Cedar Watches',$2,ARRAY['business.stock.write'],'private-reference',$3)",
            identifier, kind, owner)
        await app.state.pool.execute(
            f"INSERT INTO identity_access_grants(id,subject_id,organization_id,role,permissions) VALUES($1,$2,$3,$4,{PUBLISH})",
            uuid4(), owner, identifier, kind)
        return identifier

    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        async def ask(query):
            return await client.get('/v1/public-seller-pages', params=query)
        ask.client = client
        yield app.state.pool, account, business, ask
    await app.state.pool.close()


def answer(response):
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'no-store'
    body = response.json()
    assert body['schema_version'] == 'public-seller-page.v1'
    return body['page'], body['id']


@pytest.mark.asyncio
async def test_a_shop_whose_business_has_no_public_page_answers_with_the_account(identity):
    """The live case: the business record is not public, the listing account is; the old profile probe answered 403."""
    _, account, business, ask = identity
    owner = await account('Private Owner')
    shop = await business(owner)
    assert answer(await ask({'business': str(shop), 'account': str(owner)})) == ('account', str(owner))


@pytest.mark.asyncio
async def test_the_business_page_is_preferred_when_both_ids_have_one(identity):
    _, account, business, ask = identity
    first, second = await account('First Owner'), await account('Second Owner')
    await business(first)
    await business(second)
    assert answer(await ask({'business': str(first), 'account': str(second)})) == ('business', str(first))


@pytest.mark.asyncio
async def test_an_account_alone_is_asked_about(identity):
    _, account, business, ask = identity
    owner = await account('Private Owner')
    await business(owner)
    assert answer(await ask({'account': str(owner)})) == ('account', str(owner))
    assert answer(await ask({'business': str(owner)})) == ('business', str(owner))


@pytest.mark.asyncio
@pytest.mark.parametrize('query', [
    {},
    {'business': str(uuid4()), 'account': str(uuid4())},
    {'business': 'not-an-account', 'account': ''},
    {'business': 'has spaces', 'account': 'x' * 81},
])
async def test_no_page_under_either_id_is_an_answer_not_a_refusal(identity, query):
    _, _, _, ask = identity
    assert answer(await ask(query)) == (None, None)


@pytest.mark.asyncio
async def test_a_withdrawn_seller_has_no_page(identity):
    pool, account, business, ask = identity
    owner = await account('Private Owner')
    await business(owner)
    await pool.execute("UPDATE l02_businesses SET state='revoked'")
    assert answer(await ask({'account': str(owner)})) == (None, None)


@pytest.mark.asyncio
async def test_records_that_cannot_be_read_are_not_an_answer(identity):
    _, account, business, ask = identity
    owner = await account('Private Owner')
    await business(owner, 'dealer')
    await business(owner, 'brand')
    response = await ask({'business': str(uuid4()), 'account': str(owner)})
    assert response.status_code == 503
    assert response.json() == {'code': 'unavailable'}


@pytest.mark.asyncio
async def test_the_profile_read_still_refuses_an_id_without_a_page(identity):
    """The new question is additive: the profile read keeps its 403 for an id with no public page."""
    _, account, business, ask = identity
    shop = await business(await account('Private Owner'))
    response = await ask.client.get(f'/v1/public-profiles/{shop}?operation_id=read-1')
    assert response.status_code == 403
