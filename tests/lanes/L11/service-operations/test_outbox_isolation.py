import asyncio
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue, OutboxRelay


@pytest.mark.asyncio
async def test_module_relay_does_not_lease_another_modules_destination(directory):
    _,app,_=directory
    async with app.state.pool.acquire() as tx:
        async with tx.transaction():
            for destination in ('communications','orders'):
                await enqueue(tx,EventEnvelope(type='service.relay-proof.v1',source='service-operations',subject='proof',request_id='relay-proof',data={}),[destination])
    delivery=DependencyClient('communications','http://communications.fixture',transport=httpx.MockTransport(lambda request:httpx.Response(204)))
    try:
        relay=OutboxRelay(app.state.pool,{'communications':delivery},headers=lambda destination:{})
        assert await relay.tick()==1
        async with app.state.pool.acquire() as tx:
            unrelated=await tx.fetchrow("SELECT attempts,leased_until,delivered_at FROM outbox WHERE destination='orders'")
            assert unrelated['attempts']==0
            assert unrelated['leased_until'] is None and unrelated['delivered_at'] is None
    finally:
        await delivery.aclose()


@pytest.mark.asyncio
async def test_empty_relay_registration_is_a_noop(directory):
    _,app,_=directory
    async with app.state.pool.acquire() as tx:
        async with tx.transaction():
            await enqueue(tx,EventEnvelope(type='service.relay-proof.v1',source='service-operations',subject='proof',request_id='relay-proof',data={}),['orders'])
    assert await OutboxRelay(app.state.pool,{},headers=lambda destination:{}).tick()==0
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval('SELECT max(attempts) FROM outbox')==0


@pytest.mark.asyncio
async def test_missing_signer_leaves_intent_pending_without_claiming_peer_events(directory,monkeypatch):
    _,app,_=directory
    monkeypatch.delenv('BT_SERVICE_AUTH_PRIVATE_KEY',raising=False)
    async with app.state.pool.acquire() as tx:
        async with tx.transaction():
            await enqueue(tx,EventEnvelope(type='service.relay-proof.v1',source='service-operations',subject='proof',request_id='relay-proof',data={}),['communications'])
    stop=asyncio.Event()
    worker=asyncio.create_task(app.state.modules[0].load('dependencies.py:run')(app,stop))
    await asyncio.sleep(0)
    stop.set()
    await asyncio.wait_for(worker,1)
    async with app.state.pool.acquire() as tx:
        row=await tx.fetchrow('SELECT attempts,delivered_at FROM outbox')
        assert row['attempts']==0 and row['delivered_at'] is None


@pytest.mark.asyncio
async def test_directory_service_event_uses_signed_foundation_transport(directory,monkeypatch):
    from L11.service_operations_helpers import prove_signed_delivery
    _,app,_=directory
    await prove_signed_delivery(app,monkeypatch)


@pytest.mark.asyncio
async def test_refused_directory_event_stays_pending_with_bounded_retry(directory,monkeypatch):
    from L11.service_operations_helpers import prove_signed_delivery
    _,app,_=directory
    await prove_signed_delivery(app,monkeypatch,receiver_status=403)


@pytest.mark.asyncio
async def test_saved_choice_reaches_the_chosen_business_notice_receiver(directory, monkeypatch):
    # Regression: a saved choice named no recipient, so the chosen business never heard about it.
    import json
    import jwt
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from L11.conftest import BRAND, BUYER
    from L11.service_operations_helpers import headers
    client, app, _ = directory
    profile = {'expected_revision': 0, 'capabilities': ['maintenance'], 'contact': 'sample@example.invalid',
        'visit_en': 'Demo content.', 'visit_ar': 'محتوى تجريبي.', 'scope_en': 'Sample.', 'scope_ar': 'تجريبي.'}
    assert (await client.put(f'/v1/directory/businesses/{BRAND}', json=profile, headers=headers())).status_code == 200
    choice = (await client.post('/v1/directory/choices', headers=headers('buyer', 'choice-notice-v2'), json={
        'organization_id': str(BRAND), 'capability': 'maintenance', 'purpose': 'servicing', 'expected_revision': 0, 'profile_revision': 1})).json()
    async with app.state.pool.acquire() as tx:
        row = await tx.fetchrow("SELECT destination,envelope FROM outbox WHERE envelope->>'type' LIKE 'service.directory-choice-saved.%'")
    envelope = json.loads(row['envelope']) if isinstance(row['envelope'], str) else dict(row['envelope'])
    assert row['destination'] == 'business-notices'
    assert envelope['type'] == 'service.directory-choice-saved.v2' and envelope['subject'] == str(BRAND)
    assert envelope['data'] == {'resource_id': choice['id'], 'revision': 1, 'organization_id': str(BRAND)}
    # The customer stays private: no buyer identifier anywhere in the event.
    assert str(BUYER) not in json.dumps(envelope)
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', private.private_bytes(serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    stop, received = asyncio.Event(), []

    def receive(request):
        claims = jwt.decode(request.headers['Authorization'][7:], private.public_key(), algorithms=['RS256'],
            issuer=app.state.settings.auth_issuer, audience='communications')
        received.append((request.url.path, claims['sub'], json.loads(request.content)['type']))
        stop.set()
        return httpx.Response(200, json={'accepted': True})

    def dependency(name, url, **kwargs):
        if name == 'communications':
            kwargs['transport'] = httpx.MockTransport(receive)
        return DependencyClient(name, url, **kwargs)
    worker = next(module for module in app.state.modules if module.id == 'L11.directory').load('dependencies.py:run')
    monkeypatch.setitem(worker.__globals__, 'DependencyClient', dependency)
    await asyncio.wait_for(worker(app, stop), 3)
    # The profile receipt keeps its V1 path; only the choice goes to the business notice receiver.
    assert sorted(received) == [('/internal/v1/inbox/business-notices/events', 'service-operations', 'service.directory-choice-saved.v2'),
                                ('/internal/v1/inbox/events', 'service-operations', 'service.directory-published.v1')]
