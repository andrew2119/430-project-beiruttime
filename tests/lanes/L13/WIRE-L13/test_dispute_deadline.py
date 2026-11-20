from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from inspect import getmodule
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import uuid4

import jwt
import pytest
from bt_runtime.app.settings import Settings
from bt_runtime.modules import Module, discover
from cryptography.hazmat.primitives.asymmetric.rsa import generate_private_key
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from httpx import ASGITransport, AsyncClient
from service_app.main import create_app


@pytest.mark.asyncio
async def test_trust_admitted_hold_uses_the_matching_longer_handoff_window(monkeypatch, tmp_path):
    root = Path(__file__).resolve().parents[4]
    trust = Module(
        id='L18.disputes', root=root / 'services/trust/modules/disputes',
        routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=(),
    )
    service, source_type, command_type = (
        trust.load(f'service.py:{name}') for name in ('Service', 'Source', 'Command')
    )
    key = generate_private_key(public_exponent=65537, key_size=2048)

    settings = Settings(
        service_name='orders', database_url='postgresql://unused/unused',
        modules_path=root / 'services/orders/modules',
        service_auth_public_key=key.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo).decode(),
    )
    app = create_app(settings)
    journal = next(module for module in discover(settings.modules_path) if module.id == 'L13.journal')
    routes = getmodule(journal.load('dispute_routes.py:acknowledge'))
    order, watch, buyer, seller, operator, quote, recipient, receipt = (uuid4() for _ in range(8))
    now = datetime.now(timezone.utc)
    received = now - timedelta(hours=180)
    accepted_deadline = received + timedelta(hours=192)
    source = source_type(
        subject_id=str(order), watch_id=str(watch), buyer_id=str(buyer), seller_id=str(seller),
        organization_id=None, revision=1, assignment_revision=1, reviewer_id=str(operator),
        kind='business_watch', received_at=received, receipt_id=str(receipt), quote_id=str(quote),
        quote_revision=1, policy_revision=1, payment_revision=1, principal_minor=1000, buyer_fee_minor=30,
        business_fee_minor=50, recipient_id=str(recipient), ready=True, responsible_operator_id=str(operator),
    )
    actual = dict(
        state='received', receipt_id=str(receipt), watch_id=str(watch), revision=1, held=False,
        to_actor=str(buyer), from_actor=str(seller), custodian=str(buyer), quote_id=str(quote),
        quote_revision=1, policy_revision=1, buyer_received_at=received.isoformat(),
        last_receipt_at=received.isoformat(), accepted_window_hours=192, dispute_deadline=accepted_deadline.isoformat(),
    )
    monkeypatch.setattr(routes, 'lock_order', AsyncMock(return_value=dict(
        id=order, watch_id=watch, buyer_id=buyer, seller_id=seller, organization_id=None, quote_id=quote,
        revision=1, financial_revision=0, currency='USD', state='paid_held', order_kind='sale',
    )))

    class Transaction:
        operation = None
        execute = AsyncMock()

        async def fetchrow(self, query, *args):
            if 'FROM l13_dispute_refund_decisions' in query:
                return None
            if 'l13_dispute_hold_receipts' in query:
                return self.operation
            if 'l13_order_quotes' in query:
                return dict(seller_type='dealer', quote_revision=1, snapshot=dict(
                    price_minor=1000, buyer_fee_minor=30, seller_commission_minor=50, policy_revision=1,
                ))
            assert 'l13_money_operations' in query

        async def fetchval(self, query, *args):
            if 'l13_journal_groups' in query:
                return received - timedelta(hours=1)
            if 'l24_custody_records' in query or 'l24_custody_operations' in query:
                return actual
            if 'clock_timestamp()' in query:
                return now
            assert 'INSERT INTO l13_dispute_hold_receipts' in query
            operation_id, order_id, binding_hash, predecessor = args
            assert predecessor is None
            self.operation = dict(order_id=order_id, binding_hash=binding_hash)
            return operation_id

    tx = Transaction()

    @asynccontextmanager
    async def unit_of_work(pool):
        yield tx

    monkeypatch.setattr(routes, 'unit_of_work', unit_of_work)
    app.state.pool = None
    app.state.dispute_hold_authority = AsyncMock(return_value=True)
    token = jwt.encode(
        dict(sub='trust', aud='orders', iss=settings.auth_issuer, type='service', iat=now,
             exp=now + timedelta(minutes=1)),
        key, algorithm='RS256',
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        class Providers:
            async def current(self, credential, subject, organization):
                return str(buyer), source

            async def apply(self, intent):
                self.intent = intent
                response = await client.post('/internal/v1/dispute-holds', json=intent,
                                             headers={'Authorization': 'Bearer ' + token})
                assert response.status_code == 200
                return response.json()

        providers = Providers()
        disputes = service(tmp_path / 'disputes.sqlite', providers, clock=lambda: received + timedelta(hours=167))
        case = await disputes.command('test-buyer', command_type(
            subject_id=str(order), operation_id='test-open', kind='open', reason='Incorrect handoff',
            expected_revision=0, source_revision=1, assignment_revision=1,
        ))
        assert case['state'] == 'open'
        assert case['financial_operation_id'] == 'dispute_test-open'
        assert datetime.fromisoformat(providers.intent['closing_at']) == received + timedelta(hours=168)
        assert tx.operation == dict(order_id=order, binding_hash=providers.intent['binding_hash'])
        app.state.dispute_hold_authority.assert_awaited_once()
        authority_call = app.state.dispute_hold_authority.await_args
        assert authority_call.args[1].binding_hash == providers.intent['binding_hash']
        assert authority_call.kwargs == {'replay': False}
        assert await providers.apply(providers.intent) == {
            'binding_hash': providers.intent['binding_hash'], 'state': 'confirmed',
        }
        updates = [call for call in tx.execute.await_args_list
                   if call.args[0].startswith('UPDATE l08_orders SET financial_revision=')]
        assert len(updates) == 1
