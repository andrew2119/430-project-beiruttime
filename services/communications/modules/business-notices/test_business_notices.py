"""BE-14: a saved care choice leaves one notice for the chosen business, shown to its staff only."""
import time
from datetime import datetime, timezone
from uuid import UUID, uuid4
import httpx
import jwt
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_bulkheads import DependencyClient
from bt_runtime.app.settings import Settings
from service_app.main import create_app

EVENTS = '/internal/v1/inbox/business-notices/events'
BRAND, OTHER = UUID('00000000-0011-4000-8000-000000000001'), uuid4()
STAFF, BUYER, VIEWER = uuid4(), uuid4(), uuid4()


def principal(request):
    """Staff hold business.jobs.write for BRAND; the viewer belongs to BRAND without it; the buyer has no business."""
    token = request.headers.get('Authorization', '')
    organization = request.url.params.get('organization_id')
    people = {'Bearer staff': (STAFF, ['business.jobs.write']), 'Bearer colleague': (uuid4(), ['business.jobs.write']),
              'Bearer viewer': (VIEWER, ['business.profile.read']), 'Bearer buyer': (BUYER, None)}
    if token not in people:
        return httpx.Response(401)
    subject, permissions = people[token]
    if organization and (permissions is None or organization != str(BRAND)):
        return httpx.Response(403)
    actor = {'subject_id': str(subject), 'session_id': 'test', 'organization_id': organization}
    grants = [{'organization_id': str(BRAND), 'permissions': permissions}] if permissions is not None else []
    return httpx.Response(200, json={'actor': actor, 'roles': ['buyer'], 'organizations': [str(BRAND)] if grants else [],
                                     'organization_grants': grants})


@pytest_asyncio.fixture
async def api(database_url):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    settings = Settings(database_url=database_url, service_name='communications', service_auth_public_key=public)
    app = create_app(settings)

    def service_token(source='service-operations', **patch):
        return jwt.encode({'sub': source, 'iss': settings.auth_issuer, 'aud': 'communications', 'iat': int(time.time()),
                           'exp': int(time.time()) + 60, 'type': 'service', **patch}, key, algorithm='RS256')
    async with app.router.lifespan_context(app):
        await app.state.identity.aclose()
        app.state.identity = DependencyClient('identity', 'http://identity', transport=httpx.MockTransport(principal))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield app, client, service_token
        await app.state.identity.aclose()


def choice_saved(organization=BRAND, **patch):
    return {'id': str(uuid4()), 'type': 'service.directory-choice-saved.v2', 'source': 'service-operations',
            'subject': str(organization), 'time': datetime.now(timezone.utc).isoformat(), 'request_id': 'care-choice',
            'data': {'resource_id': str(uuid4()), 'revision': 1, 'organization_id': str(organization)}, **patch}


def staff(token='staff', key=None):
    return {'Authorization': 'Bearer ' + token, **({'Idempotency-Key': key} if key else {})}


@pytest.mark.asyncio
async def test_saved_choice_reaches_the_chosen_business_staff_inbox(api):
    # Regression for BE-14: the saved choice was a receipt only, so the chosen business never heard of it.
    app, client, token = api
    event = choice_saved()
    sent = await client.post(EVENTS, json=event, headers={'Authorization': 'Bearer ' + token()})
    assert sent.status_code == 200 and sent.json() == {'accepted': True}
    inbox = await client.get(f'/v1/inbox/businesses/{BRAND}', headers=staff())
    assert inbox.status_code == 200
    body = inbox.json()
    assert body['unread_count'] == body['total_count'] == 1 and body['next_cursor'] is None
    notice = body['items'][0]
    assert notice['kind'] == 'business_chosen' and notice['organization_id'] == str(BRAND)
    assert notice['resource_id'] == event['data']['resource_id'] and notice['resource_revision'] == 1
    # Identifiers only: the notice carries no customer reference or any other private customer detail.
    assert set(notice) == {'id', 'organization_id', 'kind', 'resource_id', 'resource_revision', 'event_time',
                           'read_at', 'cleared_at', 'revision'}
    assert str(BUYER) not in inbox.text
    # The notice is the business's, not a personal notice of the staff member.
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval('SELECT count(*) FROM l07_notices') == 0


@pytest.mark.asyncio
async def test_business_inbox_is_only_for_staff_who_may_act_for_that_business(api):
    _, client, token = api
    assert (await client.post(EVENTS, json=choice_saved(), headers={'Authorization': 'Bearer ' + token()})).status_code == 200
    assert (await client.get(f'/v1/inbox/businesses/{BRAND}')).status_code == 401
    assert (await client.get(f'/v1/inbox/businesses/{BRAND}', headers=staff('stranger'))).status_code == 401
    assert (await client.get(f'/v1/inbox/businesses/{BRAND}', headers=staff('buyer'))).status_code == 403
    assert (await client.get(f'/v1/inbox/businesses/{BRAND}', headers=staff('viewer'))).status_code == 403
    assert (await client.get(f'/v1/inbox/businesses/{OTHER}', headers=staff())).status_code == 403
    # A buyer's own inbox never shows the business notice.
    personal = await client.get('/v1/inbox', headers=staff('buyer'))
    assert personal.status_code == 200 and personal.json()['items'] == []


@pytest.mark.asyncio
async def test_business_notice_receiver_accepts_only_the_directory_producer_and_matching_facts(api):
    app, client, token = api
    event = choice_saved()
    assert (await client.post(EVENTS, json=event)).status_code == 401
    assert (await client.post(EVENTS, json=event, headers={'Authorization': 'Bearer ' + token('pricing')})).status_code == 403
    assert (await client.post(EVENTS, json=event, headers={'Authorization': 'Bearer ' + token(type='access')})).status_code == 403
    service = {'Authorization': 'Bearer ' + token()}
    # The v1 event names no business, so it stays a receipt on the existing inbox receiver and is refused here.
    v1 = {**event, 'type': 'service.directory-choice-saved.v1', 'data': {'resource_id': event['data']['resource_id'], 'revision': 1}}
    assert (await client.post(EVENTS, json=v1, headers=service)).status_code == 403
    assert (await client.post(EVENTS, json={**event, 'subject': str(OTHER)}, headers=service)).status_code == 409
    named = {**event, 'data': {**event['data'], 'customer_name': 'Synthetic'}}
    assert (await client.post(EVENTS, json=named, headers=service)).status_code == 422
    first = await client.post(EVENTS, json=event, headers=service)
    again = await client.post(EVENTS, json={**event, 'request_id': 'redelivery'}, headers=service)
    assert first.json() == {'accepted': True} and again.json() == {'accepted': False}
    changed = {**event, 'data': {**event['data'], 'revision': 2}}
    assert (await client.post(EVENTS, json=changed, headers=service)).status_code == 409
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval('SELECT count(*) FROM l07_business_notices') == 1


@pytest.mark.asyncio
async def test_business_notice_read_and_clear_are_shared_by_the_whole_business(api):
    _, client, token = api
    for _ in range(3):
        assert (await client.post(EVENTS, json=choice_saved(), headers={'Authorization': 'Bearer ' + token()})).status_code == 200
    first_page = (await client.get(f'/v1/inbox/businesses/{BRAND}?limit=2', headers=staff())).json()
    assert len(first_page['items']) == 2 and first_page['total_count'] == 3 and first_page['next_cursor']
    rest = (await client.get(f'/v1/inbox/businesses/{BRAND}?limit=2&cursor={first_page["next_cursor"]}', headers=staff())).json()
    assert len(rest['items']) == 1 and rest['next_cursor'] is None
    assert (await client.get(f'/v1/inbox/businesses/{BRAND}?cursor={uuid4()}', headers=staff())).status_code == 400
    notice = first_page['items'][0]
    path = f'/v1/inbox/businesses/{BRAND}/{notice["id"]}'
    assert (await client.post(path + '/read', json={'expected_revision': 1}, headers=staff())).status_code == 400
    assert (await client.post(path + '/read', json={'expected_revision': 1}, headers=staff('viewer', 'read-viewer'))).status_code == 403
    assert (await client.post(f'/v1/inbox/businesses/{OTHER}/{notice["id"]}/read', json={'expected_revision': 1},
                              headers=staff(key='read-other'))).status_code == 403
    read = await client.post(path + '/read', json={'expected_revision': 1}, headers=staff(key='read-notice'))
    assert read.status_code == 200 and read.json()['read_at'] and read.json()['revision'] == 2
    assert (await client.post(path + '/read', json={'expected_revision': 1}, headers=staff(key='read-notice'))).json() == read.json()
    assert (await client.post(path + '/clear', json={'expected_revision': 2}, headers=staff(key='read-notice'))).status_code == 409
    # A colleague sees the same read state, and a stale revision is refused.
    shared = (await client.get(f'/v1/inbox/businesses/{BRAND}', headers=staff('colleague'))).json()
    assert shared['unread_count'] == 2 and [item['read_at'] is not None for item in shared['items']].count(True) == 1
    assert (await client.post(path + '/clear', json={'expected_revision': 1}, headers=staff('colleague', 'clear-stale'))).status_code == 409
    cleared = await client.post(path + '/clear', json={'expected_revision': 2}, headers=staff('colleague', 'clear-notice'))
    assert cleared.status_code == 200 and cleared.json()['cleared_at']
    after = (await client.get(f'/v1/inbox/businesses/{BRAND}', headers=staff())).json()
    assert after['total_count'] == 2 and notice['id'] not in [item['id'] for item in after['items']]
    assert (await client.post(f'/v1/inbox/businesses/{BRAND}/{uuid4()}/read', json={'expected_revision': 1},
                              headers=staff(key='read-missing'))).status_code == 404


@pytest.mark.asyncio
async def test_same_event_naming_another_business_is_refused_and_stores_nothing(api):
    # Regression for round 03: the same envelope id resent for a second business was stored as a second notice.
    app, client, token = api
    service = {'Authorization': 'Bearer ' + token()}
    event = choice_saved()
    first = await client.post(EVENTS, json=event, headers=service)
    assert first.status_code == 200 and first.json() == {'accepted': True}
    elsewhere = {**event, 'subject': str(OTHER), 'data': {**event['data'], 'organization_id': str(OTHER)}}
    assert (await client.post(EVENTS, json=elsewhere, headers=service)).status_code == 409
    changed = {**event, 'data': {**event['data'], 'revision': 2}}
    assert (await client.post(EVENTS, json=changed, headers=service)).status_code == 409
    async with app.state.pool.acquire() as tx:
        rows = await tx.fetch('SELECT organization_id FROM l07_business_notices WHERE occurrence_id=$1', event['id'])
    assert [row['organization_id'] for row in rows] == [BRAND]
