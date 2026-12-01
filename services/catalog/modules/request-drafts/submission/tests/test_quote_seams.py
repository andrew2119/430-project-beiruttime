"""Pricing's brand quote reads the bound watch and the business member's current record access from Catalog.

Regression for F46/F47: Pricing could never issue a brand quote because Catalog's internal request
view carried no watch_id, and Catalog served no record-access read at
GET /internal/v1/customization-requests/{id}/access.
"""
import time
from uuid import uuid4

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                        serialization.NoEncryption()).decode()
PUBLIC = KEY.public_key().public_bytes(serialization.Encoding.PEM,
                                       serialization.PublicFormat.SubjectPublicKeyInfo).decode()
ISSUER = 'beirut-time-identity'


def peer(sender, audience='catalog'):
    now = int(time.time())
    token = jwt.encode({'sub': sender, 'type': 'service', 'iss': ISSUER, 'aud': audience, 'iat': now, 'exp': now + 60},
                       PEM, algorithm='RS256')
    return {'Authorization': 'Bearer ' + token}


@pytest_asyncio.fixture
async def catalog(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='catalog',
                              service_auth_public_key=PUBLIC, auth_issuer=ISSUER))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    request_id, draft, buyer, brand = uuid4(), uuid4(), uuid4(), uuid4()
    await owner.execute("INSERT INTO l08_request_drafts(id,owner_id,content) VALUES($1,$2,'{}')", draft, buyer)
    await owner.execute('INSERT INTO catalog_customization_requests(id,draft_id,buyer_id,brand_id) VALUES($1,$2,$3,$4)',
                        request_id, draft, buyer, brand)
    await owner.execute(
        "INSERT INTO catalog_customization_revisions(request_id,revision,configuration_digest,configuration,content,"
        "actor_id,reason) VALUES($1,1,'digest','{}','{\"watch_context\": {}}',$2,'submission')", request_id, buyer)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')
    try:
        yield client, {'request': request_id, 'buyer': buyer, 'brand': brand}, owner
    finally:
        await client.aclose()
        await owner.close()
        await pool.close()


async def bind(client, facts, watch):
    """The owned watch arrives from Orders, then Service Operations assigns the people, as in production."""
    common = {'request_revision': 1, 'buyer_id': str(facts['buyer']), 'brand_id': str(facts['brand']),
              'watch_id': str(watch)}
    path = f"/internal/v2/customization-requests/{facts['request']}"
    answer = await client.post(path + '/owned-watch', headers=peer('orders'), json={
        **common, 'operation_id': str(uuid4()), 'source_revision': 1, 'expected_binding_revision': 0})
    assert answer.status_code == 200, answer.text
    people = {name: uuid4() for name in ('assessor_id', 'approver_id', 'quality_reviewer_id', 'recovery_operator_id')}
    answer = await client.post(path + '/assignment', headers=peer('service-operations'), json={
        **common, 'operation_id': str(uuid4()), 'source_revision': 1, 'expected_binding_revision': 1,
        **{name: str(value) for name, value in people.items()}})
    assert answer.status_code == 200, answer.text
    return people


async def access(client, facts, actor, organization=None, revision=1, sender='pricing'):
    return await client.get(f"/internal/v1/customization-requests/{facts['request']}/access", headers=peer(sender),
                            params={'actor_id': str(actor), 'organization_id': str(organization or facts['brand']),
                                    'expected_revision': revision})


@pytest.mark.asyncio
async def test_pricing_reads_the_bound_watch_on_the_internal_request_view(catalog):
    client, facts, _ = catalog
    path = f"/internal/v2/customization-requests/{facts['request']}"
    before = await client.get(path, headers=peer('pricing'), params={'expected_revision': 1})
    assert before.status_code == 200, before.text
    assert before.json()['watch_id'] is None
    watch = uuid4()
    await bind(client, facts, watch)
    after = (await client.get(path, headers=peer('pricing'), params={'expected_revision': 1})).json()
    assert after['watch_id'] == str(watch)
    assert after['buyer_id'] == str(facts['buyer']) and after['brand_id'] == str(facts['brand'])


@pytest.mark.asyncio
async def test_a_currently_assigned_brand_member_has_record_access(catalog):
    client, facts, _ = catalog
    people = await bind(client, facts, uuid4())
    for person in people.values():
        answer = await access(client, facts, person)
        assert answer.status_code == 200, answer.text
        assert answer.json() == {'actor_id': str(person), 'organization_id': str(facts['brand']),
                                 'request_id': str(facts['request']), 'request_revision': 1,
                                 'allowed': True, 'assignment_current': True}


@pytest.mark.asyncio
async def test_record_access_is_refused_off_assignment_or_outside_the_brand(catalog):
    client, facts, _ = catalog
    people = await bind(client, facts, uuid4())
    stranger = (await access(client, facts, uuid4())).json()
    assert stranger['allowed'] is True and stranger['assignment_current'] is False
    other = (await access(client, facts, people['assessor_id'], organization=uuid4())).json()
    assert other['allowed'] is False and other['assignment_current'] is False
    buyer = (await access(client, facts, facts['buyer'])).json()
    assert buyer['allowed'] is False and buyer['assignment_current'] is False
    # A new owned watch clears every assignment.
    answer = await client.post(f"/internal/v2/customization-requests/{facts['request']}/owned-watch",
                               headers=peer('orders'), json={
                                   'operation_id': str(uuid4()), 'source_revision': 2, 'expected_binding_revision': 2,
                                   'request_revision': 1, 'buyer_id': str(facts['buyer']),
                                   'brand_id': str(facts['brand']), 'watch_id': str(uuid4())})
    assert answer.status_code == 200, answer.text
    for person in people.values():
        cleared = await access(client, facts, person)
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()['allowed'] is True and cleared.json()['assignment_current'] is False


@pytest.mark.asyncio
async def test_correction_requires_a_new_assignment_receipt(catalog):
    client, facts, owner = catalog
    watch = uuid4()
    people = await bind(client, facts, watch)
    async with owner.transaction():
        await owner.execute('UPDATE catalog_customization_requests SET revision=2 WHERE id=$1', facts['request'])
        await owner.execute(
            'INSERT INTO catalog_customization_revisions(request_id,revision,configuration_digest,configuration,content,'
            'actor_id,reason) SELECT request_id,2,configuration_digest,configuration,content,$2,\'correction\' '
            'FROM catalog_customization_revisions WHERE request_id=$1 AND revision=1',
            facts['request'], people['assessor_id'],
        )

    path = f"/internal/v2/customization-requests/{facts['request']}"
    corrected = await client.get(path, headers=peer('pricing'), params={'expected_revision': 2})
    assert corrected.status_code == 200, corrected.text
    assert corrected.json()['watch_id'] == str(watch)
    for person in people.values():
        stale = await access(client, facts, person, revision=2)
        assert stale.status_code == 200, stale.text
        assert stale.json()['request_revision'] == 2
        assert stale.json()['allowed'] is True and stale.json()['assignment_current'] is False

    rebound = await client.post(path + '/assignment', headers=peer('service-operations'), json={
        'operation_id': str(uuid4()), 'source_revision': 2, 'expected_binding_revision': 2,
        'request_revision': 2, 'buyer_id': str(facts['buyer']), 'brand_id': str(facts['brand']),
        'watch_id': str(watch), **{name: str(value) for name, value in people.items()},
    })
    assert rebound.status_code == 200, rebound.text
    for person in people.values():
        fresh = await access(client, facts, person, revision=2)
        assert fresh.status_code == 200, fresh.text
        assert fresh.json()['allowed'] is True and fresh.json()['assignment_current'] is True


@pytest.mark.asyncio
async def test_record_access_is_for_pricing_and_the_current_revision_only(catalog):
    client, facts, _ = catalog
    people = await bind(client, facts, uuid4())
    assessor = people['assessor_id']
    assert (await access(client, facts, assessor, revision=2)).status_code == 409
    assert (await access(client, facts, assessor, sender='orders')).status_code == 403
    path = f"/internal/v1/customization-requests/{facts['request']}/access"
    query = {'actor_id': str(assessor), 'organization_id': str(facts['brand']), 'expected_revision': 1}
    assert (await client.get(path, params=query)).status_code == 401
    assert (await client.get(path, params=query, headers=peer('pricing', audience='pricing'))).status_code == 401
    unknown = await client.get(f'/internal/v1/customization-requests/{uuid4()}/access', params=query,
                               headers=peer('pricing'))
    assert unknown.status_code == 404
