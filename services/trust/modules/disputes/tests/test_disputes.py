"""Census F32: a buyer opens a dispute, the seller side answers and an independent reviewer decides it.

Identity and Orders are versioned peer fixtures; the Trust database is real. Orders applies each money step and
answers confirmed, pending or denied with the same binding digest.
"""
import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_contracts_core.models import Actor
from bt_runtime.app.settings import Settings
from bt_runtime.principal import CurrentPrincipal, OrganizationGrant
from service_app import main as trust

pytest_plugins = ['bt_runtime.testing']

MODULE = Path(__file__).resolve().parents[1]
BUYER, SELLER, RESPONDER, REVIEWER, MEMBER_REVIEWER, OUTSIDER = (uuid4() for _ in range(6))
ORGANIZATION = uuid4()
PRICE = 640000
BASE = '/v1/disputes'


class Peers:
    def __init__(self):
        self.order, self.watch, self.quote = str(uuid4()), str(uuid4()), str(uuid4())
        self.kind = 'business_watch'
        self.received = datetime.now(timezone.utc) - timedelta(hours=2)
        self.answers = {'open': 'confirmed', 'refund': 'confirmed', 'release': 'confirmed'}
        self.applied = []
        self.joined = set()

    def source(self):
        return {'subject_id': self.order, 'watch_id': self.watch, 'watch_title': 'Rolex Datejust 36',
                'buyer_id': str(BUYER), 'seller_id': str(SELLER), 'organization_id': str(ORGANIZATION),
                'kind': self.kind, 'revision': 4, 'receipt_id': 'receipt-' + self.order[:8] if self.received else None,
                'received_at': self.received.isoformat() if self.received else None, 'quote_id': self.quote,
                'quote_revision': 1, 'policy_revision': 1, 'payment_revision': 1, 'principal_minor': PRICE,
                'buyer_fee_minor': PRICE * 3 // 100, 'business_fee_minor': PRICE * 5 // 100,
                'recipient_id': str(BUYER), 'paid_held': True, 'hold_state': 'none', 'window_hours': None}

    def handle(self, request):
        who = request.headers.get('authorization', '').removeprefix('Bearer ')
        if request.url.host == 'identity':
            reviewer = who in (str(REVIEWER), str(MEMBER_REVIEWER))
            allowed = ['business.records.read'] if who == str(RESPONDER) else []
            grants = [OrganizationGrant(organization_id=ORGANIZATION, roles=['member'], permissions=allowed)] \
                if who in (str(RESPONDER), str(MEMBER_REVIEWER)) or who in self.joined else []
            principal = CurrentPrincipal(actor=Actor(subject_id=who, session_id='test'), roles=[],
                                         permissions=['disputes.review'] if reviewer else [],
                                         organizations=[g.organization_id for g in grants], organization_grants=grants)
            return httpx.Response(200, json=principal.model_dump(mode='json'))
        path = request.url.path
        if who == str(OUTSIDER):
            return httpx.Response(403)
        if path.endswith('/source'):
            return httpx.Response(200, json=self.source())
        if path.endswith('/orders'):
            closes = self.received + timedelta(hours=168) if self.received else None
            return httpx.Response(200, json={'items': [{
                'subject_id': self.order, 'watch_id': self.watch, 'watch_title': 'Rolex Datejust 36', 'role': 'buyer',
                'kind': self.kind, 'principal_minor': PRICE,
                'received_at': self.received.isoformat() if self.received else None,
                'closing_at': closes.isoformat() if closes else None}], 'next_offset': None})
        if path.endswith('/apply'):
            binding = json.loads(request.content)
            self.applied.append(binding)
            return httpx.Response(200, json={'financial_operation_id': binding['financial_operation_id'],
                                             'binding_hash': binding['binding_hash'],
                                             'state': self.answers[binding['action']]})
        return httpx.Response(404)


class Quiet:
    """The service's background loops are not part of these requests."""

    def __init__(self, app, workers):
        pass

    def start(self):
        pass

    async def close(self):
        pass


@pytest_asyncio.fixture
async def api(database_url, monkeypatch):
    monkeypatch.setitem(trust._create_app.__globals__, 'LoopSupervisor', Quiet)
    peers = Peers()
    app = trust.create_app(Settings(database_url=database_url, service_name='trust', modules_path=MODULE,
                                    service_auth_public_key=''))
    async with app.router.lifespan_context(app):
        app.state.dispute_clients = {name: DependencyClient(name, 'http://' + name,
                                                            transport=httpx.MockTransport(peers.handle))
                                     for name in ('identity', 'orders')}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield client, peers
        for client in app.state.dispute_clients.values():
            await client.aclose()


def auth(actor):
    return {'Authorization': 'Bearer ' + str(actor)}


def pdf():
    return b'%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n'


async def upload(client, peers, actor, content=None, key=None):
    content = content or pdf()
    return await client.post(f'{BASE}/evidence/{peers.order}', content=content, headers={
        **auth(actor), 'Content-Type': 'application/pdf', 'X-Content-SHA256': hashlib.sha256(content).hexdigest(),
        'Idempotency-Key': key or uuid4().hex})


def command(context, kind, reason, evidence=(), amount=0, organization=None):
    return {'schema_version': 'disputes.v1', 'operation_id': uuid4().hex, 'subject_id': context['subject_id'],
            'organization_id': organization, 'expected_revision': context['expected_revision'],
            'source_revision': context['source_revision'], 'assignment_revision': context['assignment_revision'],
            'kind': kind, 'reason': reason, 'evidence': list(evidence), 'amount_minor': amount}


async def context(client, peers, actor):
    answer = await client.get(f'{BASE}/{peers.order}/context', headers=auth(actor))
    assert answer.status_code == 200, answer.text
    return answer.json()


@pytest.mark.asyncio
async def test_buyer_opens_seller_answers_and_an_independent_reviewer_refunds_the_watch_price(api):
    client, peers = api
    picker = (await client.get(f'{BASE}/orders?role=buyer', headers=auth(BUYER))).json()
    assert [(item['watch_title'], item['case_state']) for item in picker['items']] == [('Rolex Datejust 36', None)]
    ready = await context(client, peers, BUYER)
    assert (ready['role'], ready['actions'], ready['waiting_reason']) == ('buyer', ['open'], None)

    staged = (await upload(client, peers, BUYER)).json()
    body = command(ready, 'open', 'The bracelet clasp is broken and was not in the listing.', [staged])
    opened = await client.post(f'{BASE}/commands', json=body, headers=auth(BUYER))
    assert opened.status_code == 200, opened.text
    assert (opened.json()['state'], opened.json()['next_actor']) == ('open', 'support')
    assert 'reason' not in opened.json() and 'evidence' not in opened.json()
    assert (await client.post(f'{BASE}/commands', json=body, headers=auth(BUYER))).json() == opened.json()
    changed = {**body, 'reason': 'Another reason under the same action reference.'}
    assert (await client.post(f'{BASE}/commands', json=changed, headers=auth(BUYER))).json()['error']['code'] == 'conflict'
    assert peers.applied[0]['action'] == 'open' and peers.applied[0]['principal_minor'] == PRICE

    seller = await context(client, peers, RESPONDER)
    assert (seller['role'], seller['actions']) == ('responder', ['respond'])
    answered = await client.post(f'{BASE}/commands', headers=auth(RESPONDER), json=command(
        seller, 'respond', 'The clasp was photographed closed before dispatch.', organization=str(ORGANIZATION)))
    assert answered.json()['state'] == 'responded', answered.text

    # A member without the records permission sees nothing of the case and still cannot review it.
    assert (await client.get(BASE, headers=auth(MEMBER_REVIEWER))).json()['items'] == []
    assert (await client.get(f'{BASE}/queue', headers=auth(MEMBER_REVIEWER))).json()['items'] == []
    assert (await client.post(f'{BASE}/{peers.order}/claim', headers=auth(MEMBER_REVIEWER))).status_code == 403
    # The staff member who listed the watch has left the business: no case in the list and none to open.
    assert (await client.get(BASE, headers=auth(SELLER))).json()['items'] == []
    assert (await client.get(f'{BASE}/{peers.order}/context', headers=auth(SELLER))).status_code == 403
    queued = (await client.get(f'{BASE}/queue', headers=auth(REVIEWER))).json()['items']
    assert [(item['state'], item['reviewer_assigned']) for item in queued] == [('responded', False)]
    claimed = await client.post(f'{BASE}/{peers.order}/claim', headers=auth(REVIEWER))
    assert claimed.status_code == 200, claimed.text
    review = claimed.json()
    assert (review['role'], review['actions'], review['assignment_revision']) == ('reviewer', ['refund', 'release'], 1)
    # A reviewer who then joins the selling business stops seeing the case.
    peers.joined.add(str(REVIEWER))
    assert (await client.get(BASE, headers=auth(REVIEWER))).json()['items'] == []
    peers.joined.clear()
    assert len((await client.get(BASE, headers=auth(REVIEWER))).json()['items']) == 1
    assert review['case']['reason'].startswith('The bracelet') and review['case']['response']['by'] == 'responder'
    shown = await client.get(f'{BASE}/evidence/{peers.order}/{staged["reference"]}', headers=auth(REVIEWER))
    assert shown.status_code == 200 and shown.json()['media_type'] == 'application/pdf'

    too_much = command(review, 'refund', 'Clasp damage confirmed from both sides.', amount=PRICE + 1)
    assert (await client.post(f'{BASE}/commands', json=too_much, headers=auth(REVIEWER))).json()['error']['code'] == 'invalid'
    peers.answers['refund'] = 'pending'
    refund = command(review, 'refund', 'Clasp damage confirmed from both sides.', amount=PRICE)
    reserved = await client.post(f'{BASE}/commands', json=refund, headers=auth(REVIEWER))
    assert (reserved.json()['state'], reserved.json()['amount_minor']) == ('refund_pending', PRICE), reserved.text
    assert peers.applied[-1]['recipient_id'] == str(BUYER) and peers.applied[-1]['action'] == 'refund'
    peers.answers['refund'] = 'confirmed'
    looked = await client.get(f'{BASE}/operations/{refund["operation_id"]}?subject_id={peers.order}',
                              headers=auth(REVIEWER))
    assert looked.json()['state'] == 'refunded', looked.text
    mine = (await client.get(BASE, headers=auth(BUYER))).json()['items']
    assert [(item['role'], item['state'], item['amount_minor']) for item in mine] == [('buyer', 'refunded', PRICE)]


@pytest.mark.asyncio
async def test_the_window_is_waiting_before_receipt_and_closed_after_it(api):
    client, peers = api
    peers.received = None
    waiting = await context(client, peers, BUYER)
    assert (waiting['waiting_reason'], waiting['actions'], waiting['closing_at']) == ('not_received', [], None)
    peers.received = datetime.now(timezone.utc) - timedelta(hours=170)
    late = await context(client, peers, BUYER)
    assert late['actions'] == []
    refused = await client.post(f'{BASE}/commands', headers=auth(BUYER),
                                json=command(late, 'open', 'The dial has a scratch.'))
    assert (refused.status_code, refused.json()['error']['code']) == (409, 'late')
    assert refused.json()['error']['closing_at']


@pytest.mark.asyncio
async def test_a_private_sale_waits_for_a_passed_inspection(api):
    client, peers = api
    peers.kind = 'private_watch'
    waiting = await context(client, peers, BUYER)
    assert (waiting['waiting_reason'], waiting['actions']) == ('inspection_required', [])


@pytest.mark.asyncio
async def test_an_unconfirmed_hold_cannot_be_claimed(api):
    client, peers = api
    peers.answers['open'] = 'pending'
    ready = await context(client, peers, BUYER)
    opened = await client.post(f'{BASE}/commands', headers=auth(BUYER),
                               json=command(ready, 'open', 'The watch stops after a few hours.'))
    assert opened.json()['state'] == 'hold_pending', opened.text
    assert (await client.get(f'{BASE}/queue', headers=auth(REVIEWER))).json()['items'] == []
    assert (await client.post(f'{BASE}/{peers.order}/claim', headers=auth(REVIEWER))).status_code == 409


@pytest.mark.asyncio
async def test_orders_refusing_the_hold_leaves_no_protection_and_strangers_see_nothing(api):
    client, peers = api
    peers.answers['open'] = 'denied'
    ready = await context(client, peers, BUYER)
    denied = await client.post(f'{BASE}/commands', headers=auth(BUYER),
                               json=command(ready, 'open', 'The watch stops after a few hours.'))
    assert (denied.json()['state'], denied.json()['pending_reason']) == ('denied', 'orders_denied'), denied.text
    assert (await client.get(f'{BASE}/{peers.order}', headers=auth(OUTSIDER))).status_code == 403
    assert (await client.get(f'{BASE}/queue', headers=auth(BUYER))).status_code == 403
    assert (await upload(client, peers, OUTSIDER)).status_code == 403
