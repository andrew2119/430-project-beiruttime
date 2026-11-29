"""Listing questions as the communications service serves them: current identity, the published listing, the database."""
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_contracts_core.models import Actor
from bt_runtime.app import main as foundation
from bt_runtime.app.settings import Settings
from bt_runtime.principal import CurrentPrincipal
from service_app.main import create_app

pytest_plugins = ['bt_runtime.testing']
MODULES = Path(__file__).resolve().parents[2]
MIGRATION = Path(__file__).resolve().parents[1] / 'migrations/L18_0001_listing_questions.sql'
LISTING, WATCH, SELLER, BUYER, BUSINESS, OTHER_BUSINESS, COLLEAGUE = (str(uuid4()) for _ in range(7))
REPORTER, MODERATOR, OPERATOR = (str(uuid4()) for _ in range(3))
# Platform grants as identity projects them: the moderator holds the questions permission, the other operator does not.
GRANTS = {MODERATOR: (['buyer', 'operator'], ['listing-questions.moderate']), OPERATOR: (['buyer', 'operator'], ['moderation.review'])}


class Quiet:
    """The service's background loops are not part of these requests."""

    def __init__(self, app, workers):
        pass

    def start(self):
        pass

    async def close(self):
        pass


class Upstream:
    """Identity's current principal and catalog's published listing, as the service reaches them over HTTP."""

    def __init__(self):
        self.identity, self.catalog, self.listing, self.calls = 200, 200, {}, []

    def __call__(self, request):
        self.calls.append(request)
        if request.url.host == 'identity.test':
            if self.identity != 200:
                return httpx.Response(self.identity, json={'error': {'code': 'unauthorized'}})
            subject, _, organization = request.headers['authorization'].removeprefix('Bearer ').partition('@')
            roles, permissions = GRANTS.get(subject, (['buyer'], []))
            return httpx.Response(200, json=CurrentPrincipal(actor=Actor(subject_id=subject, organization_id=organization or None,
                session_id='sample-session'), roles=roles, permissions=permissions).model_dump(mode='json'))
        if self.catalog == 'down':
            raise httpx.ConnectError('catalog cannot be reached', request=request)
        key = request.url.path.split('/')[3]
        if self.catalog != 200:
            return httpx.Response(self.catalog, json={'error': {'code': 'not_found'}})
        return httpx.Response(200, json={'id': key, 'revision': 3, 'status': 'published', 'physical_watch_id': WATCH,
            'seller_id': SELLER, 'organization_id': None, **self.listing})


@pytest_asyncio.fixture
async def service(database_url, database_owner_url, monkeypatch):
    owner = await asyncpg.connect(database_owner_url)
    try:
        if await owner.fetchval("SELECT to_regclass('l18_questions')") is None:
            await owner.execute(MIGRATION.read_text())
    finally:
        await owner.close()
    monkeypatch.setattr(foundation, 'LoopSupervisor', Quiet)
    monkeypatch.setenv('CATALOG_API_URL', 'http://catalog.configured:8000')
    app = create_app(Settings(database_url=database_url, service_name='communications', modules_path=MODULES, service_auth_public_key=''))
    upstream = Upstream()
    async with app.router.lifespan_context(app):
        # The service reaches catalog at its configured address.
        assert str(app.state.catalog.client.base_url) == 'http://catalog.configured:8000'
        app.state.identity = DependencyClient('identity', 'http://identity.test', transport=httpx.MockTransport(upstream))
        app.state.catalog = DependencyClient('catalog', 'http://catalog.test', transport=httpx.MockTransport(upstream))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield client, upstream
        await app.state.identity.aclose()
        await app.state.catalog.aclose()


def ask(operation='ask-1', **changes):
    return {'operation_id': operation, 'kind': 'ask', 'watch_id': WATCH, 'source_revision': 3,
            'expected_revision': 0, 'question_id': 'question-1', 'text': 'Is the bracelet original?'} | changes


def session(subject, organization=None):
    return {'Authorization': f'Bearer {subject}' + (f'@{organization}' if organization else '')}


@pytest.mark.asyncio
async def test_visitor_reads_the_questions_of_a_published_listing(service):
    client, upstream = service
    response = await client.get(f'/v1/listing-questions/{LISTING}')
    assert response.status_code == 200
    assert response.json()['items'] == [] and response.json()['total'] == 0
    assert response.json()['watch_id'] == WATCH and response.json()['source_revision'] == 3
    assert [call.url.path for call in upstream.calls] == [f'/v1/listings/{LISTING}/publication']
    suggest = await client.post(f'/v1/listing-questions/{LISTING}/suggest', json={'text': 'original?', 'page': 0})
    assert suggest.status_code == 200 and suggest.json()['total'] == 0


@pytest.mark.asyncio
async def test_a_clean_question_is_published_and_one_with_contact_details_stays_hidden(service):
    client, upstream = service
    receipt = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(BUYER))
    assert receipt.status_code == 200
    assert (receipt.json()['state'], receipt.json()['pending_reason'], receipt.json()['next_actor']) == ('published', None, None)
    assert upstream.calls[0].url.path == '/internal/v1/principal'
    again = await client.get(f'/v1/listing-questions/{LISTING}/operations/ask-1', headers=session(BUYER))
    assert again.status_code == 200 and again.json() == receipt.json()
    for operation, key, text in (('ask-2', 'question-2', 'Call me on +961 70 123 456'), ('ask-3', 'question-3', 'هل يمكنك إرسال صورة جواز السفر؟')):
        held = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(operation, question_id=key, text=text), headers=session(BUYER))
        assert held.status_code == 200 and held.json()['state'] == 'held'
    public = (await client.get(f'/v1/listing-questions/{LISTING}')).json()
    assert [(row['id'], row['question']) for row in public['items']] == [('question-1', 'Is the bracelet original?')]
    assert public['total'] == 1
    answer = ask('answer-1', kind='answer', expected_revision=1, text='Yes, with its box.')
    answered = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=answer, headers=session(SELLER))
    assert answered.status_code == 200 and answered.json()['state'] == 'published'
    assert (await client.get(f'/v1/listing-questions/{LISTING}')).json()['items'][0]['answer'] == 'Yes, with its box.'
    assert (await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask())).status_code == 403


async def reported(client):
    """A published question that another buyer reports, which takes it off the public list."""
    await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(BUYER))
    report = ask('report-1', kind='report', expected_revision=1, text='Offensive wording')
    assert (await client.post(f'/v1/listing-questions/{LISTING}/commands', json=report, headers=session(REPORTER))).json()['state'] == 'reported'


@pytest.mark.asyncio
async def test_a_platform_moderator_reviews_and_hides_a_reported_question(service, database_url):
    client, _ = service
    await reported(client)
    listing = (await client.get(f'/v1/listing-questions/{LISTING}', headers=session(MODERATOR))).json()
    assert (listing['can_moderate'], listing['assigned_question_ids'], listing['total']) == (True, ['question-1'], 0)
    review = await client.get(f'/v1/listing-questions/{LISTING}/review/question-1', headers=session(MODERATOR))
    assert review.status_code == 200
    assert (review.json()['state'], review.json()['reports_total'], review.json()['reports'][0]['reason']) == ('reported', 1, 'Offensive wording')
    hide = ask('hide-1', kind='hide', expected_revision=2, text='Abusive wording')
    hidden = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=hide, headers=session(MODERATOR))
    assert hidden.status_code == 200 and (hidden.json()['state'], hidden.json()['revision']) == ('hidden', 3)
    store = await asyncpg.connect(database_url)
    try:
        assert [tuple(row) for row in await store.fetch('SELECT actor, question, reason FROM l18_question_audit')] == [(MODERATOR, 'question-1', 'Abusive wording')]
    finally:
        await store.close()


@pytest.mark.asyncio
async def test_review_and_hiding_need_the_platform_permission_and_nothing_else_changes(service):
    client, upstream = service
    await reported(client)
    hide = ask('hide-1', kind='hide', expected_revision=2, text='Abusive wording')
    for headers in (session(BUYER), session(SELLER), session(REPORTER), session(OPERATOR)):
        listing = await client.get(f'/v1/listing-questions/{LISTING}', headers=headers)
        assert listing.status_code == 200 and (listing.json()['can_moderate'], listing.json()['assigned_question_ids']) == (False, [])
        assert (await client.get(f'/v1/listing-questions/{LISTING}/review/question-1', headers=headers)).status_code == 403
        assert (await client.post(f'/v1/listing-questions/{LISTING}/commands', json=hide, headers=headers)).status_code == 403
    # A business session never moderates, even on its own business's listing.
    upstream.listing = {'organization_id': BUSINESS}
    business = await client.get(f'/v1/listing-questions/{LISTING}', headers=session(MODERATOR, BUSINESS))
    assert business.status_code == 200 and business.json()['can_moderate'] is False
    assert (await client.get(f'/v1/listing-questions/{LISTING}/review/question-1', headers=session(MODERATOR, BUSINESS))).status_code == 403
    assert (await client.post(f'/v1/listing-questions/{LISTING}/commands', json=hide, headers=session(MODERATOR, BUSINESS))).status_code == 403
    upstream.listing = {}
    # The permission gives no answering, and a moderator never reviews their own question.
    moderator = (await client.get(f'/v1/listing-questions/{LISTING}', headers=session(MODERATOR))).json()
    assert moderator['can_answer'] is False
    answer = ask('answer-9', kind='answer', expected_revision=2, text='Yes')
    assert (await client.post(f'/v1/listing-questions/{LISTING}/commands', json=answer, headers=session(MODERATOR))).status_code == 403
    own = ask('ask-9', question_id='question-9', text='Does it keep time?')
    assert (await client.post(f'/v1/listing-questions/{LISTING}/commands', json=own, headers=session(MODERATOR))).json()['state'] == 'published'
    assert 'question-9' not in (await client.get(f'/v1/listing-questions/{LISTING}', headers=session(MODERATOR))).json()['assigned_question_ids']
    assert (await client.get(f'/v1/listing-questions/{LISTING}/review/question-9', headers=session(MODERATOR))).status_code == 403


@pytest.mark.asyncio
async def test_the_seller_is_recognised_and_cannot_ask_on_their_own_listing(service):
    client, _ = service
    listing = (await client.get(f'/v1/listing-questions/{LISTING}', headers=session(SELLER))).json()
    assert listing['can_answer'] is True
    assert (await client.get(f'/v1/listing-questions/{LISTING}', headers=session(BUYER))).json()['can_answer'] is False
    denied = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(SELLER))
    assert denied.status_code == 403 and denied.json()['error']['code'] == 'denied'


@pytest.mark.asyncio
async def test_business_sessions_reach_only_their_own_business_listings(service):
    client, upstream = service
    upstream.listing = {'seller_id': COLLEAGUE, 'organization_id': BUSINESS}
    other = await client.get(f'/v1/listing-questions/{LISTING}', headers=session(BUYER, OTHER_BUSINESS))
    assert other.status_code == 403 and other.json()['error']['code'] == 'denied'
    own = await client.get(f'/v1/listing-questions/{LISTING}', headers=session(COLLEAGUE, BUSINESS))
    assert own.status_code == 200 and own.json()['can_answer'] is True
    assert (await client.get(f'/v1/listing-questions/{LISTING}')).status_code == 200


@pytest.mark.asyncio
async def test_the_seller_of_a_business_listing_cannot_ask_on_it_from_their_own_session(service):
    client, upstream = service
    upstream.listing = {'seller_id': COLLEAGUE, 'organization_id': BUSINESS}
    listing = await client.get(f'/v1/listing-questions/{LISTING}', headers=session(COLLEAGUE))
    assert listing.status_code == 200 and listing.json()['can_answer'] is False
    own = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(COLLEAGUE))
    assert own.status_code == 403 and own.json()['error']['code'] == 'denied'
    asked = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask('ask-2'), headers=session(BUYER))
    assert asked.status_code == 200 and asked.json()['state'] == 'published'


@pytest.mark.asyncio
@pytest.mark.parametrize('catalog,status,code', [(404, 403, 'denied'), (422, 403, 'denied'), (500, 503, 'unavailable'), ('down', 503, 'unavailable')])
async def test_listing_not_published_or_catalog_unreachable(service, catalog, status, code):
    client, upstream = service
    upstream.catalog = catalog
    for response in (await client.get(f'/v1/listing-questions/{LISTING}'),
                     await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(BUYER))):
        assert response.status_code == status
        assert response.json()['error']['code'] == code
        assert set(response.json()['error']['message']) == {'en', 'ar'}


@pytest.mark.asyncio
async def test_answers_for_another_listing_or_unpublished_state_are_never_trusted(service):
    client, upstream = service
    for change in ({'id': str(uuid4())}, {'status': 'hidden'}, {'revision': '3'}, {'seller_id': None}):
        upstream.listing = change
        assert (await client.get(f'/v1/listing-questions/{LISTING}')).status_code == 503


@pytest.mark.asyncio
async def test_a_listing_reference_that_is_not_a_listing_is_denied_without_asking_catalog(service):
    client, upstream = service
    response = await client.get('/v1/listing-questions/not-a-listing')
    assert response.status_code == 403 and response.json()['error']['code'] == 'denied'
    assert upstream.calls == []


@pytest.mark.asyncio
async def test_an_expired_session_is_asked_to_sign_in(service):
    client, upstream = service
    upstream.identity = 401
    response = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(BUYER))
    assert response.status_code == 401
    assert response.json()['error']['code'] == 'unauthorized'
    upstream.identity = 403
    assert (await client.get(f'/v1/listing-questions/{LISTING}', headers=session(BUYER))).status_code == 403
