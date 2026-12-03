"""Census F30: the assigned independent expert records a result on the real Trust database.

Identity and Orders are versioned peer fixtures. Decision 306 = 1: a failure charges the 5% commission only,
the return trip is 0 and the return waits for support.
"""
import base64
import hashlib
import time
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import jwt
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_contracts_core.models import Actor
from bt_runtime.app.settings import Settings
from bt_runtime.principal import CurrentPrincipal
from service_app import main as trust

pytest_plugins = ['bt_runtime.testing']

MODULE = Path(__file__).resolve().parents[1]
EXPERT, OTHER_EXPERT, SELLER, BUYER, OUTSIDER = (uuid4() for _ in range(5))
PRICE = 400000
BASE = '/v1/private-inspections'
SERVICE_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
SERVICE_PUBLIC = SERVICE_KEY.public_key().public_bytes(
    serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


def jpeg_with_location():
    """A tiny JPEG whose EXIF block carries a place; the stored copy must not."""
    app0 = b'\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00'
    exif = b'Exif\x00\x00GPS 33.89N 35.50E'
    app1 = b'\xff\xe1' + (len(exif) + 2).to_bytes(2, 'big') + exif
    return b'\xff\xd8' + app0 + app1 + FRAME + SCAN + b'\xff\xd9'


def segment(marker, payload):
    return bytes((0xFF, marker)) + (len(payload) + 2).to_bytes(2, 'big') + payload


FRAME = segment(0xC0, b'\x08\x00\x01\x00\x01\x01\x01\x11\x00')
# Picture data with a stuffed FF and a restart marker, both of which belong to the scan.
SCAN = segment(0xDA, b'\x01\x01\x00\x00\x3f\x00') + b'\x11\xff\x00\x22\xff\xd0\x33'


class Peers:
    def __init__(self):
        self.subject, self.watch, self.order = uuid4(), uuid4(), uuid4()
        self.expert = EXPERT
        self.return_trip = 0
        self.custody = 'with_expert'
        self.collection = None
        self.quote = uuid4()
        self.received = datetime.now(timezone.utc) - timedelta(hours=1)

    def source(self):
        now = datetime.now(timezone.utc)
        return {'subject_id': str(self.subject), 'order_id': str(self.order), 'watch_id': str(self.watch),
                'watch_revision': 2, 'assignment_revision': 1, 'quote_id': str(self.quote), 'quote_revision': 1,
                'policy_revision': 1, 'source_revision': 3, 'seller_id': str(SELLER), 'buyer_id': str(BUYER),
                'expert_id': str(self.expert), 'seller_kind': 'private', 'commitment_current': True,
                'payment_state': 'paid_held', 'payment_operation_id': str(self.order), 'payment_revision': 1,
                'custody_receipt_id': str(self.order), 'custody_watch_revision': 2,
                'custody_to_actor': str(self.expert), 'authorized_recipient': str(self.expert),
                'received_at': self.received.isoformat(), 'custody_current': True,
                'incident_open': False, 'currency': 'USD', 'price_minor': PRICE,
                'buyer_fee_minor': PRICE * 3 // 100, 'seller_commission_minor': PRICE * 5 // 100,
                'return_trip_minor': self.return_trip, 'return_line_accepted': True,
                'saved_simulated_method_id': str(SELLER), 'checked_at': (now - timedelta(seconds=1)).isoformat(),
                'valid_until': (now + timedelta(minutes=2)).isoformat()}

    def handle(self, request):
        who = request.headers.get('authorization', '').removeprefix('Bearer ')
        if request.url.host == 'identity':
            permissions = [] if who == str(OUTSIDER) else ['private-inspection.perform']
            principal = CurrentPrincipal(actor=Actor(subject_id=who, session_id='test'), roles=['operator'],
                                         permissions=permissions, organizations=[], organization_grants=[])
            return httpx.Response(200, json=principal.model_dump(mode='json'))
        path = request.url.path
        if path.endswith('/assigned'):
            items = [] if who != str(self.expert) else [{
                'subject_id': str(self.subject), 'order_id': str(self.order), 'watch_id': str(self.watch),
                'listing_id': None, 'watch_title': 'Omega Seamaster 300', 'custody_state': self.custody,
                'assigned_at': datetime.now(timezone.utc).isoformat()}]
            return httpx.Response(200, json={'items': items, 'next_offset': None})
        if path.endswith('/source'):
            if who != str(self.expert):
                return httpx.Response(403)
            if self.custody != 'with_expert':
                return httpx.Response(409)
            return httpx.Response(200, json=self.source())
        if '/collections/' in path:
            return httpx.Response(200, json=self.collection) if self.collection else httpx.Response(404)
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
                                    service_auth_public_key=SERVICE_PUBLIC))
    async with app.router.lifespan_context(app):
        app.state.inspection_clients = {name: DependencyClient(name, 'http://' + name,
                                                               transport=httpx.MockTransport(peers.handle))
                                        for name in ('identity', 'orders')}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            client.app_settings = app.state.settings
            yield client, peers
        for client in app.state.inspection_clients.values():
            await client.aclose()


def auth(actor=EXPERT):
    return {'Authorization': 'Bearer ' + str(actor)}


async def upload(client, peers, content=None, key=None):
    return await send(client, peers, content or jpeg_with_location(), 'image/jpeg', key)


def command(workspace, result, verdicts, reason='Movement, case and papers checked against the listing.'):
    keys = ('subject_id', 'watch_id', 'watch_revision', 'actor_id', 'organization_id', 'assignment_revision',
            'quote_id', 'quote_revision', 'policy_revision', 'source_revision', 'expected_revision',
            'custody_receipt_id', 'checklist_revision')
    return {**{key: workspace[key] for key in keys}, 'schema_version': 'private-inspection.v1',
            'operation_id': str(uuid4()), 'evidence_refs': workspace['evidence_refs'][:1],
            'checklist': [{'item': item, 'verdict': verdict}
                          for item, verdict in zip(('identity', 'movement', 'case', 'provenance'), verdicts)],
            'result': result, 'reason': reason}


@pytest.mark.asyncio
async def test_assigned_expert_records_a_pass_and_the_watch_page_shows_it(api):
    client, peers = api
    listed = await client.get(f'{BASE}/assigned', headers=auth())
    assert listed.status_code == 200, listed.text
    assert [(item['watch_title'], item['state'], item['evidence_count']) for item in listed.json()['items']] == [
        ('Omega Seamaster 300', None, 0)]
    assert (await client.get(f'/v1/public/private-inspections/watches/{peers.watch}')).json()['inspection'] is None

    key = uuid4().hex
    staged = await upload(client, peers, key=key)
    assert staged.status_code == 200, staged.text
    evidence = staged.json()
    again = await upload(client, peers, key=key)
    assert again.json() == evidence
    stored = await client.get(f'{BASE}/{peers.subject}/evidence/{evidence["reference"]}', headers=auth())
    content = base64.b64decode(stored.json()['content_base64'])
    assert b'GPS' not in content and content.startswith(b'\xff\xd8') and content.endswith(b'\xff\xd9')
    assert hashlib.sha256(content).hexdigest() == evidence['sha256'] and len(content) == evidence['size']

    workspace = (await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth())).json()
    assert workspace['evidence_refs'] == [evidence['reference']] and workspace['organization_id'] is None
    body = command(workspace, 'passed', ['passed'] * 4)
    receipt = await client.post(f'{BASE}/results', json=body, headers=auth())
    assert receipt.status_code == 200, receipt.text
    assert (receipt.json()['state'], receipt.json()['revision']) == ('passed', 1)
    assert (await client.post(f'{BASE}/results', json=body, headers=auth())).json() == receipt.json()
    changed = {**body, 'reason': 'A different reason under the same action reference.'}
    assert (await client.post(f'{BASE}/results', json=changed, headers=auth())).json()['error']['code'] == 'operation_conflict'

    public = (await client.get(f'/v1/public/private-inspections/watches/{peers.watch}')).json()
    assert (public['inspection'], public['watch_revision'], public['revision']) == ('passed', 2, 1)
    listed = (await client.get(f'{BASE}/assigned', headers=auth())).json()['items']
    assert (listed[0]['state'], listed[0]['evidence_count']) == ('passed', 1)
    current = (await client.get(f'{BASE}/{peers.subject}/current', headers=auth())).json()
    assert current['inspection_prerequisite_passed'] and not current['seller_payout_blocked']


@pytest.mark.asyncio
async def test_the_assigned_list_does_not_call_a_result_passed_once_it_no_longer_matches_the_watch(api):
    """Walk w074 step 21: the card read Passed while the workspace said the earlier result no longer matches."""
    client, peers = api
    await upload(client, peers)
    workspace = (await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth())).json()
    assert (await client.post(f'{BASE}/results', json=command(workspace, 'passed', ['passed'] * 4), headers=auth())).status_code == 200
    listed = (await client.get(f'{BASE}/assigned', headers=auth())).json()['items']
    assert (listed[0]['state'], listed[0]['revision']) == ('passed', 1)
    peers.quote = uuid4()  # Orders now reports the watch under a different quote, so the earlier result is not about it
    after = (await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth())).json()
    assert after['current_state'] is None and after['expected_revision'] == 1
    listed = (await client.get(f'{BASE}/assigned', headers=auth())).json()['items']
    assert (listed[0]['state'], listed[0]['revision']) == (None, 1)
    # Nothing says the result changed when Orders cannot report the watch right now, so it stays as recorded.
    peers.custody = 'returned'
    listed = (await client.get(f'{BASE}/assigned', headers=auth())).json()['items']
    assert listed[0]['state'] == 'passed'


@pytest.mark.asyncio
async def test_failure_charges_the_five_percent_commission_only_and_the_return_waits_for_support(api):
    client, peers = api
    await upload(client, peers)
    workspace = (await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth())).json()
    failed = await client.post(f'{BASE}/results', json=command(workspace, 'failed', ['passed', 'failed', 'passed', 'passed']),
                               headers=auth())
    assert failed.status_code == 200, failed.text
    current = (await client.get(f'{BASE}/{peers.subject}/current', headers=auth())).json()
    assert current['charge_amount_minor'] == PRICE * 5 // 100 == 20000
    assert (current['refundable_watch_price_minor'], current['refundable_fee_minor']) == (PRICE, 0)
    assert current['return_blocked'] and current['next_actor'] == 'support'
    public = (await client.get(f'/v1/public/private-inspections/watches/{peers.watch}')).json()
    assert (public['inspection'], public['watch_revision'], public['revision'], public['recorded_at']) == (
        None, None, 0, None)
    waiting = (await client.get(f'{BASE}/{peers.subject}/return-readiness', headers=auth())).json()
    assert waiting['return_blocked'] and waiting['pending_reason'] == 'collection_unavailable'
    # A failure is never replaced by an ordinary pass.
    workspace = (await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth())).json()
    retry = await client.post(f'{BASE}/results', json=command(workspace, 'passed', ['passed'] * 4), headers=auth())
    assert retry.json()['error']['code'] == 'operational_decision_required'


@pytest.mark.asyncio
async def test_only_the_assigned_expert_holding_the_watch_may_record(api):
    client, peers = api
    assert (await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth(OUTSIDER))).status_code == 403
    assert (await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth(OTHER_EXPERT))).status_code == 403
    assert (await client.get(f'{BASE}/assigned', headers=auth(OUTSIDER))).status_code == 403
    peers.custody = 'awaiting_handover'
    waiting = await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth())
    assert (waiting.status_code, waiting.json()['error']['code']) == (409, 'prerequisites_required')
    assert (await upload(client, peers)).status_code == 409


@pytest.mark.asyncio
async def test_a_return_trip_charge_is_refused_because_decision_306_sets_it_to_zero(api):
    client, peers = api
    peers.return_trip = 1500
    refused = await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth())
    assert (refused.status_code, refused.json()['error']['code']) == (409, 'retained_economics_required')


@pytest.mark.asyncio
async def test_a_file_that_is_not_what_it_claims_is_refused(api):
    client, peers = api
    fake = b'%PDF-1.7 not really a photo'
    refused = await client.post(f'{BASE}/{peers.subject}/evidence', content=fake, headers={
        **auth(), 'Content-Type': 'image/jpeg', 'X-Content-SHA256': hashlib.sha256(fake).hexdigest(),
        'Idempotency-Key': uuid4().hex})
    assert (refused.status_code, refused.json()['error']['code']) == (422, 'evidence_invalid')


async def send(client, peers, content, media, key=None):
    return await client.post(f'{BASE}/{peers.subject}/evidence', content=content, headers={
        **auth(), 'Content-Type': media, 'X-Content-SHA256': hashlib.sha256(content).hexdigest(),
        'Idempotency-Key': key or uuid4().hex})


def chunk(kind, payload):
    return len(payload).to_bytes(4, 'big') + kind + payload + zlib.crc32(kind + payload).to_bytes(4, 'big')


PNG_MAGIC = b'\x89PNG\r\n\x1a\n'
PNG_HEADER = chunk(b'IHDR', b'\x00\x00\x00\x01\x00\x00\x00\x01\x08\x00\x00\x00\x00')
PNG_PICTURE = chunk(b'IDAT', zlib.compress(b'\x00\x00'))


@pytest.mark.asyncio
@pytest.mark.parametrize('media,content', [
    ('image/jpeg', b'\xff\xd8\xff\xda\x00\x02'),
    ('image/jpeg', b'\xff\xd8' + SCAN + b'\xff\xd9'),
    ('image/jpeg', b'\xff\xd8' + FRAME + b'\xff\xd9'),
    ('image/jpeg', b'\xff\xd8' + FRAME + SCAN),
    ('image/png', PNG_MAGIC + chunk(b'IEND', b'')),
    ('image/png', PNG_MAGIC + PNG_HEADER + chunk(b'IEND', b'')),
    ('image/png', PNG_MAGIC + PNG_HEADER + PNG_PICTURE),
    ('application/pdf', b'%PDF-1.7\n1 0 obj'),
])
async def test_an_unfinished_file_is_refused(api, media, content):
    client, peers = api
    refused = await send(client, peers, content, media)
    assert (refused.status_code, refused.json()['error']['code']) == (422, 'evidence_invalid')


@pytest.mark.asyncio
async def test_whole_files_are_stored_without_private_details_and_a_turned_photo_stays_turned(api):
    client, peers = api
    # Little-endian EXIF: orientation 6 (turned right), then a place the copy must lose.
    tiff = (b'II\x2a\x00\x08\x00\x00\x00\x01\x00'
            b'\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00\x00\x00\x00\x00')
    app0 = segment(0xE0, b'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00')
    profile = segment(0xE2, b'ICC_PROFILE\x00\x01\x01colour')
    adobe = segment(0xEE, b'Adobe\x00\x64\x00\x00\x00\x00\x01')
    photo = (b'\xff\xd8' + app0 + segment(0xE0, b'JFXX\x00\x10thumbnail GPS')
             + segment(0xE1, b'Exif\x00\x00' + tiff + b'GPS 33.89N') + profile
             + segment(0xE2, b'MPF\x00GPS') + adobe + segment(0xFE, b'GPS note') + FRAME + SCAN
             + segment(0xE1, b'http://ns.adobe.com/xap/1.0/\x00GPS') + SCAN + b'\xff\xd9'
             + b'\xff\xd8' + segment(0xE1, b'Exif\x00\x00GPS appended'))
    only_turn = segment(0xE1, b'Exif\x00\x00MM\x00\x2a\x00\x00\x00\x08\x00\x01'
                              b'\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00')
    png = PNG_MAGIC + PNG_HEADER + chunk(b'tEXt', b'Location\x00GPS') + PNG_PICTURE + chunk(b'IEND', b'') + b'GPS'
    pdf = b'%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'
    for media, content, kept in (
            ('image/jpeg', photo, b'\xff\xd8' + app0 + only_turn + profile + adobe + FRAME + SCAN + SCAN + b'\xff\xd9'),
            ('image/png', png, PNG_MAGIC + PNG_HEADER + PNG_PICTURE + chunk(b'IEND', b'')),
            ('application/pdf', pdf, pdf)):
        staged = await send(client, peers, content, media)
        assert staged.status_code == 200, staged.text
        stored = await client.get(f'{BASE}/{peers.subject}/evidence/{staged.json()["reference"]}', headers=auth())
        assert base64.b64decode(stored.json()['content_base64']) == kept


def service_token(settings, sub='orders', aud='trust'):
    now = int(time.time())
    return {'Authorization': 'Bearer ' + jwt.encode({'sub': sub, 'iss': settings.auth_issuer, 'aud': aud,
                                                      'type': 'service', 'iat': now, 'exp': now + 60},
                                                     SERVICE_KEY, algorithm='RS256')}


@pytest.mark.asyncio
async def test_orders_reads_the_result_bound_to_the_assignment_and_custody_receipt(api):
    client, peers = api
    path = f'/internal/v1/private-inspections/{peers.subject}/result'
    signed = service_token(client.app_settings)
    assert (await client.get(path, headers=signed)).status_code == 404
    await upload(client, peers)
    workspace = (await client.get(f'{BASE}/{peers.subject}/workspace', headers=auth())).json()
    await client.post(f'{BASE}/results', json=command(workspace, 'passed', ['passed'] * 4), headers=auth())
    read = await client.get(path, headers=signed)
    assert read.status_code == 200, read.text
    fact = read.json()
    assert (fact['order_id'], fact['expert_id'], fact['custody_receipt_id']) == (
        str(peers.order), str(EXPERT), str(peers.order))
    assert (fact['result'], fact['revision'], fact['assignment_revision'], fact['watch_revision']) == ('passed', 1, 1, 2)
    assert fact['valid_until'] > fact['recorded_at']
    assert (await client.get(path, headers=auth())).status_code == 401
    assert (await client.get(path, headers=service_token(client.app_settings, sub='auction'))).status_code == 403
    assert (await client.get(path, headers=service_token(client.app_settings, aud='orders'))).status_code == 401
