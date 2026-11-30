import base64
import struct
import zlib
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
from bt_runtime.modules import discover

pytest_plugins = ["bt_runtime.testing"]
MODULES = Path(__file__).resolve().parents[2]
REVIEWS = '/v1/listing-reviews'
VALIDATE = '/internal/v1/listing-eligibility/validate'


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))


PHOTO = base64.b64encode(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
                         + chunk(b'IDAT', zlib.compress(b'\0\0\0\0')) + chunk(b'IEND', b'')).decode()


@pytest_asyncio.fixture
async def desk(database_url):
    app = create_app(Settings(database_url=database_url, service_name='identity', modules_path=MODULES))
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
                                           serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    app.state.settings.service_auth_public_key = app.state.settings.auth_public_key = public
    app.state.pool = await db.create_pool(database_url)
    module = next(m for m in discover(MODULES) if m.id == 'L02.private-review')
    app.state.listing_eligibility_review = module.load('listing_review.py:ReviewProvider')()
    seller, operator, case = uuid4(), uuid4(), uuid4()
    sessions = {seller: uuid4(), operator: uuid4()}
    async with app.state.pool.acquire() as tx:
        for account, name in ((seller, 'Test Seller'), (operator, 'Test Operator')):
            await tx.execute("INSERT INTO identity_accounts(id,email,display_name,password_hash) VALUES($1,$2,$3,'test-password-hash')",
                             account, f'{account}@example.test', name)
            await tx.execute("INSERT INTO identity_sessions(id,subject_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
                             sessions[account], account)
        await tx.execute("INSERT INTO identity_private_applications(id,subject_id,revision,status,identity_name,contact,payout_reference) VALUES($1,$2,1,'approved','Test Seller','seller@example.test','DEMO-test')", case, seller)
        await tx.execute("INSERT INTO l02_private_reviews(id,application_id,applicant_id,reviewer_id,application_revision,state) VALUES($1,$2,$3,$4,1,'approved')", uuid4(), case, seller, operator)
        await tx.execute("INSERT INTO identity_access_grants(id,subject_id,role,permissions) VALUES($1,$2,'private_seller',ARRAY['identity.listings.publish'])", uuid4(), seller)
        await tx.execute("INSERT INTO identity_access_grants(id,subject_id,role,permissions) VALUES($1,$2,'operator',ARRAY['identity.private-seller.assign','identity.private-seller.review'])", uuid4(), operator)
    now = datetime.now(timezone.utc)

    def token(**claims):
        return jwt.encode(dict(claims, iss='beirut-time-identity', iat=now, exp=now + timedelta(minutes=5)), key, algorithm='RS256')

    def person(account, operation=None):
        # The sample accounts keep their first access revision; no step here changes their access.
        headers = {'Authorization': 'Bearer ' + token(sub=str(account), sid=str(sessions[account]), type='access', aud='beirut-time', access_revision=1)}
        return headers | ({'Idempotency-Key': operation} if operation else {})

    async def listing(index):
        listing_id = uuid4()
        binding = dict(schema_version='listing-eligibility.v1', operation_id=f'test-publication-{index}',
                       subject_id=str(listing_id), listing_id=str(listing_id), watch_id=str(uuid4()),
                       actor_id=str(seller), organization_id=None, expected_revision=1, identity_digest=str(index) * 64)
        service = {'Authorization': 'Bearer ' + token(sub='catalog', type='service', aud='identity'),
                   'Idempotency-Key': binding['operation_id']}
        answer = await client.post(VALIDATE, json=binding, headers=service)
        assert answer.status_code == 200 and answer.json()['state'] == 'pending'
        return binding

    async def submitted(binding, index):
        path = f"{REVIEWS}/{binding['listing_id']}"
        code = (await client.post(path + '/challenges', json={'revision': 0}, headers=person(seller, f'test-issue-{index}'))).json()
        sent = await client.post(path + '/submissions', headers=person(seller, f'test-submit-{index}'), json=dict(
            revision=code['revision'], challenge_id=code['challenge_id'], code=code['code'], photo_base64=PHOTO))
        assert sent.status_code == 200 and sent.json()['state'] == 'pending'

    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        yield app, client, seller, operator, person, listing, submitted
    await app.state.pool.close()


@pytest.mark.asyncio
async def test_waiting_listing_is_listed_and_reviewed_listing_is_not(desk):
    app, client, seller, operator, person, listing, submitted = desk
    reviewed, waiting, unsent = await listing(1), await listing(2), await listing(3)
    await submitted(reviewed, 1)
    await submitted(waiting, 2)
    await client.post(f"{REVIEWS}/{unsent['listing_id']}/challenges", json={'revision': 0}, headers=person(seller, 'test-issue-3'))

    path = f"{REVIEWS}/{reviewed['listing_id']}"
    opened = (await client.get(path + '/review', headers=person(operator))).json()
    assert (opened['state'], opened['can_assign'], opened['can_assign_self'], opened['can_decide']) == ('pending', True, True, False)
    assigned = await client.post(path + '/assignment', headers=person(operator, 'test-assign-1'),
                                 json={'revision': opened['revision'], 'reviewer_id': str(operator)})
    assert assigned.status_code == 200
    opened = (await client.get(path + '/review', headers=person(operator))).json()
    assert opened['can_decide'] and opened['evidence_available'] and opened['reviewer_name'] == 'Test Operator'
    decided = await client.post(path + '/decision', headers=person(operator, 'test-decide-1'), json=dict(
        revision=opened['revision'], assignment_revision=opened['assignment_revision'],
        verdict='approved', reason='Watch and code match.'))
    assert decided.status_code == 200 and decided.json()['state'] == 'approved'

    queue = await client.get(REVIEWS, headers=person(operator))
    assert queue.status_code == 200
    body = queue.json()
    assert (body['total'], body['page'], body['page_size']) == (1, 1, 25)
    [item] = body['items']
    assert item['listing_id'] == waiting['listing_id'] and item['watch_id'] == waiting['watch_id']
    assert (item['seller_id'], item['seller_name'], item['reviewer_id']) == (str(seller), 'Test Seller', None)
    assert item['listing_revision'] == 1 and item['revision'] == 2 and item['waiting_since']


@pytest.mark.asyncio
async def test_waiting_list_is_oldest_first_and_operator_only(desk):
    app, client, seller, operator, person, listing, submitted = desk
    first, second = await listing(1), await listing(2)
    await submitted(first, 1)
    await submitted(second, 2)
    async with app.state.pool.acquire() as tx:
        await tx.execute("""UPDATE l02_listing_reviews SET proof=jsonb_set(proof,'{submitted_at}',to_jsonb((now()-interval '2 hours')::text))
            WHERE listing_id=$1""", second['listing_id'])
    listed = (await client.get(REVIEWS, headers=person(operator))).json()['items']
    assert [item['listing_id'] for item in listed] == [second['listing_id'], first['listing_id']]
    paged = (await client.get(REVIEWS + '?page=2&page_size=1', headers=person(operator))).json()
    assert [item['listing_id'] for item in paged['items']] == [first['listing_id']] and paged['total'] == 2
    assert (await client.get(REVIEWS, headers=person(seller))).status_code == 403
    assert (await client.get(f"{REVIEWS}/{first['listing_id']}/review", headers=person(seller))).status_code == 403
    async with app.state.pool.acquire() as tx:
        await tx.execute("UPDATE identity_access_grants SET revoked_at=now() WHERE subject_id=$1", operator)
    assert (await client.get(REVIEWS, headers=person(operator))).status_code == 403


@pytest.mark.asyncio
async def test_seller_reads_the_possession_step_of_their_listing(desk):
    app, client, seller, operator, person, listing, submitted = desk
    binding = await listing(1)
    path = f"{REVIEWS}/{binding['listing_id']}"
    step = (await client.get(path, headers=person(seller))).json()
    assert (step['state'], step['revision'], step['can_issue'], step['can_submit']) == ('required', 0, True, False)
    assert (step['listing_id'], step['watch_id'], step['listing_revision']) == (binding['listing_id'], binding['watch_id'], 1)
    assert (step['pending_reason'], step['next_actor']) == ('possession_proof_required', 'seller')
    await client.post(path + '/challenges', json={'revision': 0}, headers=person(seller, 'test-issue-1'))
    step = (await client.get(path, headers=person(seller))).json()
    assert (step['state'], step['can_issue'], step['can_submit']) == ('issued', False, True) and step['expires_at']
    assert (await client.get(path, headers=person(operator))).status_code == 403


@pytest.mark.asyncio
async def test_verification_choices_name_people_and_follow_current_authority(desk):
    app, client, seller, operator, person, listing, submitted = desk
    applicant, case = uuid4(), uuid4()
    async with app.state.pool.acquire() as tx:
        await tx.execute("INSERT INTO identity_accounts(id,email,display_name,password_hash) VALUES($1,$2,'Test Applicant','test-password-hash')",
                         applicant, f'{applicant}@example.test')
        await tx.execute("INSERT INTO identity_private_applications(id,subject_id,revision,status,identity_name,contact,payout_reference) VALUES($1,$2,1,'pending','Test Applicant','applicant@example.test','DEMO-test')",
                         case, applicant)
    path = '/v2/private-review-choices'
    answer = await client.get(path, headers=person(operator))
    assert answer.status_code == 200
    body = answer.json()
    assert [(item['application_id'], item['applicant_name']) for item in body['waiting']] == [(str(case), 'Test Applicant')]
    assert [item['applicant_name'] for item in body['assigned']] == ['Test Seller']
    [review] = body['reviews']
    assert (review['reviewer_id'], review['applicant_name'], review['reviewer_name']) == (str(operator), 'Test Seller', 'Test Operator')
    assert body['reviewers'] == [{'reviewer_id': str(operator), 'name': 'Test Operator'}]
    assert (await client.get(path, headers=person(seller))).status_code == 403
    async with app.state.pool.acquire() as tx:
        await tx.execute("UPDATE identity_access_grants SET permissions=ARRAY['identity.private-seller.review'] WHERE subject_id=$1", operator)
    narrowed = (await client.get(path, headers=person(operator))).json()
    assert (narrowed['waiting'], narrowed['reviews'], narrowed['reviewers']) == ([], [], [])
    assert [item['applicant_name'] for item in narrowed['assigned']] == ['Test Seller']
    async with app.state.pool.acquire() as tx:
        await tx.execute("UPDATE identity_access_grants SET revoked_at=now() WHERE subject_id=$1", operator)
    assert (await client.get(path, headers=person(operator))).status_code == 403
