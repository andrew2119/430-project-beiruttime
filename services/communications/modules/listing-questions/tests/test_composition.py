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
REPORTER, MODERATOR, OPERATOR, DEALER, FORMER = (str(uuid4()) for _ in range(5))
# Platform grants as identity projects them: the moderator holds the questions permission, the other operator does not.
GRANTS = {MODERATOR: (['buyer', 'operator'], ['listing-questions.moderate']), OPERATOR: (['buyer', 'operator'], ['moderation.review'])}
# Current business memberships. The former member listed a watch for the business and has since left it.
MEMBERS = {DEALER: [BUSINESS], COLLEAGUE: [BUSINESS], BUYER: [OTHER_BUSINESS]}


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
        self.identity, self.business, self.catalog, self.listing, self.calls = 200, 200, 200, {}, []

    def __call__(self, request):
        self.calls.append(request)
        if request.url.host == 'identity.test':
            if self.identity != 200:
                return httpx.Response(self.identity, json={'error': {'code': 'unauthorized'}})
            if self.business != 200 and 'organization_id' in request.url.params:
                if self.business == 'down':
                    raise httpx.ConnectError('identity cannot be reached', request=request)
                return httpx.Response(self.business, json={'error': {'code': 'unauthorized'}})
            subject = request.headers['authorization'].removeprefix('Bearer ')
            roles, permissions = GRANTS.get(subject, (['buyer'], []))
            memberships = MEMBERS.get(subject, [])
            # As identity does: a session is a business session only when asked for a business its person belongs to.
            selected = request.url.params.get('organization_id')
            if selected is not None and selected not in memberships:
                return httpx.Response(403, json={'error': {'code': 'forbidden'}})
            return httpx.Response(200, json=CurrentPrincipal(actor=Actor(subject_id=subject, organization_id=selected,
                session_id='sample-session'), roles=roles, permissions=permissions, organizations=memberships).model_dump(mode='json'))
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


def session(subject):
    return {'Authorization': f'Bearer {subject}'}


def principal_reads(upstream):
    return [str(call.url) for call in upstream.calls if call.url.host == 'identity.test']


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


# Contact details the built-in check holds: phone numbers, links with or without a scheme, and an identity document.
PHONES = ('Call me on +961 70 123 456', 'My number is 03 123456', 'Text 70-123-456', 'Ring 0096170123456',
          # Dotted mobile numbers have the shape of a price but no currency next to them.
          'WhatsApp 70.123.456', 'Call 71.234.567', 'Call 3.123.456',
          # A country code in brackets, after two spaces, a slash or a full stop.
          'Call me (+961) 70.123.456', 'Call +961  70.123.456', 'Call +961 / 70.123.456', 'Call +961. 70.123.456',
          # A short head, a slash and the rest of the number.
          'My number is 03/123456', 'Text 70/123456',
          # A contact word right before a dotted number, even with a currency word beside it.
          'WhatsApp 70.123.456 USD', 'Call: 71.234.567 LBP', 'واتساب 70.123.456 دولار',
          # The word for "number" with "my" or a contact word, an attached "my", other everyday words and an en dash.
          'Phone number 70.123.456 USD', 'My number: 70.123.456 USD', 'Mobile no. 70.123.456 USD',
          'WhatsApp – 70.123.456 USD', 'رقمي 70.123.456 دولار', 'موبايلي 70.123.456 دولار', 'واتس اب 70.123.456 دولار',
          'خلوي 70.123.456 دولار', 'تلفون 70.123.456 دولار',
          # Other dashes, Arabic digits, an invisible character and comma groups.
          'Call me on 70\u2013123\u2013456', 'Call me on 70\u2212123\u2212456', 'اتصل على ٧٠ ١٢٣ ٤٥٦', 'Text 70\u200b123456',
          'My number is 70,123,456', 'اتصل بي على ٧٠،١٢٣،٤٥٦', 'Reach me (+961) 70,123,456', 'It is 03,123,456', 'It is 70,12,34,56',
          # A currency that belongs to another number, and a country code beside a currency.
          'Ring 70123456 $500 cash', 'I have 70123456 $500 cash', 'I pay 500 USD 70123456', 'It is 96170123456 LBP')
LINKS = ('Message me on instagram.com/watchdealer', 'Write to t.me/watchdealer', 'More at dealer.lb', 'Chat on wa.me/96170123456')
HELD_QUESTIONS = PHONES + LINKS + ('هل يمكنك إرسال صورة جواز السفر؟',)
# Ordinary watch questions: sizes, references, abbreviations, years, prices, dates and the watch's own serial number.
ORDINARY_QUESTIONS = ('Is it 39.5 mm?', 'Ref. 5513 or 5512?', 'Does it come with its papers, e.g. the box?', 'Was it made in 2019-2020?',
                      'Is the price 1.500.000 LBP?', 'Would you take 1,500,000 for it?', 'Is the serial number on the case back intact?',
                      'Is the price 12.500.000 LBP or 9.000 USD?', 'Was it bought on 12/05/2019?', 'Is the strap 1/2 inch wider?',
                      'Call me about the 1.500.000 LBP price',
                      # The word for "number" on its own is also the everyday word for the final price.
                      'شو آخر رقم 1.500.000 ليرة؟', 'Final number 1.500.000 LBP?',
                      # Prices without grouping, in Arabic digits or with commas.
                      'Is the price 1500000 LBP?', 'السعر ١.٥٠٠.٠٠٠ ليرة؟', 'السعر ١٥٠٠٠٠٠ ليرة؟', 'Is 1,500,000 LBP final?')


@pytest.mark.asyncio
async def test_a_clean_question_is_published_and_one_with_contact_details_stays_hidden(service):
    client, upstream = service
    receipt = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(BUYER))
    assert receipt.status_code == 200
    assert (receipt.json()['state'], receipt.json()['pending_reason'], receipt.json()['next_actor']) == ('published', None, None)
    assert upstream.calls[0].url.path == '/internal/v1/principal'
    again = await client.get(f'/v1/listing-questions/{LISTING}/operations/ask-1', headers=session(BUYER))
    assert again.status_code == 200 and again.json() == receipt.json()
    for number, text in enumerate(HELD_QUESTIONS):
        held = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(f'held-{number}', question_id=f'question-held-{number:02}', text=text), headers=session(BUYER))
        assert held.status_code == 200 and held.json()['state'] == 'held', text
    for number, text in enumerate(ORDINARY_QUESTIONS):
        published = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(f'ordinary-{number}', question_id=f'question-ordinary-{number:02}', text=text), headers=session(BUYER))
        assert published.status_code == 200 and published.json()['state'] == 'published', text
    public = (await client.get(f'/v1/listing-questions/{LISTING}')).json()
    assert [(row['id'], row['question']) for row in public['items']] == [('question-1', 'Is the bracelet original?')] + [
        (f'question-ordinary-{number:02}', text) for number, text in enumerate(ORDINARY_QUESTIONS)]
    assert public['total'] == 1 + len(ORDINARY_QUESTIONS)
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
async def test_a_moderator_sees_held_and_reported_questions_first(service):
    client, _ = service
    await reported(client)
    for key, text, state in (('question-2', 'Does it keep time?', 'published'), ('question-3', 'Call me on +961 70 123 456', 'held')):
        sent = ask(f'ask-{key}', question_id=key, text=text)
        assert (await client.post(f'/v1/listing-questions/{LISTING}/commands', json=sent, headers=session(BUYER))).json()['state'] == state
    listing = (await client.get(f'/v1/listing-questions/{LISTING}', headers=session(MODERATOR))).json()
    assert listing['assigned_question_ids'] == ['question-3', 'question-1', 'question-2']


@pytest.mark.asyncio
async def test_running_the_migration_again_changes_nothing(service, database_owner_url):
    client, _ = service
    await reported(client)
    owner = await asyncpg.connect(database_owner_url)
    try:
        await owner.execute(MIGRATION.read_text())
        assert await owner.fetchval("SELECT state FROM l18_questions WHERE id = 'question-1'") == 'reported'
    finally:
        await owner.close()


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


def dealer_listing(upstream, seller=DEALER):
    upstream.listing = {'seller_id': seller, 'organization_id': BUSINESS}


@pytest.mark.asyncio
async def test_the_seller_of_a_dealer_listing_answers_once_identity_confirms_the_business(service):
    client, upstream = service
    dealer_listing(upstream)
    assert (await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(BUYER))).json()['state'] == 'published'
    upstream.calls.clear()
    listing = await client.get(f'/v1/listing-questions/{LISTING}', headers=session(DEALER))
    assert listing.status_code == 200 and listing.json()['can_answer'] is True
    # Identity is asked for the person, then for that person acting for the listing's own business.
    assert principal_reads(upstream) == ['http://identity.test/internal/v1/principal',
                                         f'http://identity.test/internal/v1/principal?organization_id={BUSINESS}']
    answer = ask('answer-1', kind='answer', expected_revision=1, text='Yes, with its box.')
    answered = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=answer, headers=session(DEALER))
    assert answered.status_code == 200 and (answered.json()['state'], answered.json()['revision']) == ('published', 2)
    public = (await client.get(f'/v1/listing-questions/{LISTING}')).json()['items']
    assert [(row['question'], row['answer'], row['seller']) for row in public] == [('Is the bracelet original?', 'Yes, with its box.', DEALER)]


@pytest.mark.asyncio
async def test_a_former_member_who_listed_it_cannot_answer_for_the_business(service):
    client, upstream = service
    dealer_listing(upstream, seller=FORMER)
    await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(BUYER))
    listing = await client.get(f'/v1/listing-questions/{LISTING}', headers=session(FORMER))
    assert listing.status_code == 200 and listing.json()['can_answer'] is False
    answer = ask('answer-1', kind='answer', expected_revision=1, text='Yes, with its box.')
    refused = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=answer, headers=session(FORMER))
    assert refused.status_code == 403 and refused.json()['error']['code'] == 'denied'
    item = (await client.get(f'/v1/listing-questions/{LISTING}')).json()['items'][0]
    assert (item['answer'], item['revision']) == (None, 1)


@pytest.mark.asyncio
async def test_only_the_listing_seller_answers_for_a_business_and_never_from_another(service):
    client, upstream = service
    dealer_listing(upstream)
    await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(REPORTER))
    answer = ask('answer-1', kind='answer', expected_revision=1, text='Yes')
    # A colleague in the same business and a member of another business are not the listing's seller.
    for person in (COLLEAGUE, BUYER):
        assert (await client.get(f'/v1/listing-questions/{LISTING}', headers=session(person))).json()['can_answer'] is False
        assert (await client.post(f'/v1/listing-questions/{LISTING}/commands', json=answer, headers=session(person))).status_code == 403


@pytest.mark.asyncio
async def test_nobody_can_ask_on_their_own_listing(service):
    client, upstream = service
    for seller, listing in ((SELLER, {}), (DEALER, {'seller_id': DEALER, 'organization_id': BUSINESS}),
                            (FORMER, {'seller_id': FORMER, 'organization_id': BUSINESS})):
        upstream.listing = listing
        own = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(f'own-{seller}', question_id=f'own-{seller}'), headers=session(seller))
        assert own.status_code == 403 and own.json()['error']['code'] == 'denied'
    asked = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(COLLEAGUE))
    assert asked.status_code == 200 and asked.json()['state'] == 'published'
    assert (await client.get(f'/v1/listing-questions/{LISTING}')).json()['total'] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('business,status,code', [(401, 401, 'unauthorized'), (500, 503, 'unavailable'), ('down', 503, 'unavailable')])
async def test_an_unconfirmed_business_session_answers_nothing(service, business, status, code):
    client, upstream = service
    dealer_listing(upstream)
    await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(BUYER))
    upstream.business = business
    answer = ask('answer-1', kind='answer', expected_revision=1, text='Yes')
    for response in (await client.get(f'/v1/listing-questions/{LISTING}', headers=session(DEALER)),
                     await client.post(f'/v1/listing-questions/{LISTING}/commands', json=answer, headers=session(DEALER))):
        assert response.status_code == status and response.json()['error']['code'] == code
    upstream.business = 200
    assert (await client.get(f'/v1/listing-questions/{LISTING}')).json()['items'][0]['answer'] is None


@pytest.mark.asyncio
async def test_two_spellings_of_one_listing_share_one_question_list(service):
    client, upstream = service
    upper, bare = LISTING.upper(), LISTING.replace('-', '')
    receipt = await client.post(f'/v1/listing-questions/{upper}/commands', json=ask(), headers=session(BUYER))
    assert receipt.status_code == 200 and receipt.json()['subject_id'] == LISTING
    for spelling in (LISTING, bare, upper):
        public = (await client.get(f'/v1/listing-questions/{spelling}')).json()
        assert [row['id'] for row in public['items']] == ['question-1']
    again = await client.get(f'/v1/listing-questions/{bare}/operations/ask-1', headers=session(BUYER))
    assert again.status_code == 200 and again.json() == receipt.json()
    answer = ask('answer-1', kind='answer', expected_revision=1, text='Yes, with its box.')
    assert (await client.post(f'/v1/listing-questions/{bare}/commands', json=answer, headers=session(SELLER))).json()['state'] == 'published'
    assert (await client.get(f'/v1/listing-questions/{upper}')).json()['items'][0]['answer'] == 'Yes, with its box.'
    # The same question reference cannot be asked again under another spelling.
    duplicate = await client.post(f'/v1/listing-questions/{bare}/commands', json=ask('ask-2'), headers=session(REPORTER))
    assert duplicate.status_code == 409
    assert {call.url.path for call in upstream.calls if call.url.host == 'catalog.test'} == {f'/v1/listings/{LISTING}/publication'}


@pytest.mark.asyncio
async def test_a_sensitive_answer_is_refused_with_a_plain_reason_and_the_question_stays_as_it_was(service, database_url):
    client, _ = service
    await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(), headers=session(BUYER))
    refused_answers = PHONES + LINKS + ('See https://example.test', 'أرسل صورة الهوية')
    for operation, text in ((f'answer-{number}', text) for number, text in enumerate(refused_answers, 1)):
        refused = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(operation, kind='answer', expected_revision=1, text=text), headers=session(SELLER))
        assert refused.status_code == 422 and refused.json()['error']['code'] == 'answer_refused'
        assert refused.json()['error']['message'] == {
            'en': 'This answer was not sent. Answers cannot include phone numbers, email addresses, links or ID details. Edit it and send again.',
            'ar': 'لم تُرسل هذه الإجابة. لا يمكن أن تتضمن الإجابات أرقام هواتف أو عناوين بريد إلكتروني أو روابط أو بيانات هوية. عدّلها وأرسلها مجدداً.'}
        pending = await client.get(f'/v1/listing-questions/{LISTING}/operations/{operation}', headers=session(SELLER))
        assert pending.json() == {'state': 'pending', 'operation_id': operation}
    public = (await client.get(f'/v1/listing-questions/{LISTING}')).json()
    assert [(row['id'], row['answer'], row['revision']) for row in public['items']] == [('question-1', None, 1)]
    store = await asyncpg.connect(database_url)
    try:
        assert await store.fetchval('SELECT state FROM l18_questions') == 'published'
        assert await store.fetchval('SELECT count(*) FROM l18_question_receipts') == 1
        assert await store.fetchval('SELECT count(*) FROM l18_question_outbox') == 1
    finally:
        await store.close()
    # The seller rewrites it, even under the same action reference, and it is published on the same question.
    rewritten = ask('answer-1', kind='answer', expected_revision=1, text='Yes, with its box.')
    answered = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=rewritten, headers=session(SELLER))
    assert answered.status_code == 200 and (answered.json()['state'], answered.json()['revision']) == ('published', 2)
    # Years and prices in an answer are not phone numbers: each is published on the same question.
    for revision, text in enumerate(('Serviced 2018-2022', 'Yes, 1.500.000 LBP, or 1,500,000 in figures'), 2):
        answered = await client.post(f'/v1/listing-questions/{LISTING}/commands', json=ask(f'ordinary-answer-{revision}', kind='answer', expected_revision=revision, text=text), headers=session(SELLER))
        assert answered.status_code == 200 and (answered.json()['state'], answered.json()['revision']) == ('published', revision + 1), text
        assert (await client.get(f'/v1/listing-questions/{LISTING}')).json()['items'][0]['answer'] == text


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
