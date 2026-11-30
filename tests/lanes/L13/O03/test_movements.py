"""Contract and transaction-adapter cases; real database constraints remain separate."""

import json
from contextlib import nullcontext
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from bt_contracts_core.errors import PublicError
from pydantic import ValidationError


def economics(kind='sale'):
    return dict(order_kind=kind, currency='USD', price_minor=500000,
                buyer_fee_minor=15000 if kind == 'sale' else 0, seller_commission_minor=25000,
                seller_net_minor=475000, shipping_minor=0, tax_minor=0,
                payable_minor=515000 if kind == 'sale' else 500000,
                return_fee_minor=2000, refundable_max_minor=500000)


@pytest.fixture
def ledger(modules, monkeypatch):
    contract = modules('bt_contracts.orders.journal.v3', 'packages/contracts-orders/journal/v3.py')
    kernel = modules('o03_movements', 'services/orders/modules/journal/movements.py')
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'synthetic-signing-secret-for-local-proofs-only')
    now = datetime(2026, 11, 16, tzinfo=timezone.utc)
    order = {key: uuid4() for key in ('id', 'watch_id', 'quote_id', 'buyer_id', 'seller_id')}
    order.update(revision=3, state='paid_held', currency='USD', total_minor=515000,
                 organization_id=None, order_kind='sale')
    destination_id, payment_id = uuid4(), uuid4()
    destination = dict(id=destination_id, owner_id=order['buyer_id'], organization_id=None, revision=1, route='card', reference='SIM-RECIPIENT-' + str(destination_id))
    request = contract.Movement(operation_id=uuid4(), order_id=order['id'], watch_id=order['watch_id'],
        actor_id=order['buyer_id'], organization_id=None, expected_revision=3,
        quote_id=order['quote_id'], quote_revision=2, source_id=uuid4(), source_revision=1,
        kind='refund', amount_minor=500000, recipient_id=order['buyer_id'], destination=destination, original_payment_attempt_id=payment_id)
    current = contract.CurrentAuthority(request=request, money=economics(), valid_until=now + timedelta(minutes=1),
        permitted=True, responsible_actor_id=uuid4(), permitted_refund_minor=500000,
        private_sale=True, inspection_failed=True, release_ready=True, hold=False,
        received_at=now - timedelta(days=4), window_ends_at=now)
    state = dict(operations={}, callbacks={}, postings=[], origins=[], entries=[], events=[], reads=0, receivables={},
                 reconciliations=[], release_checks=set(), confirmations={}, declines=[], held_pending=[], resolved=set(), snapshot={key: value for key, value in economics().items() if key not in {'order_kind', 'refundable_max_minor'}} | {'policy_revision': 7})

    async def reader(tx, command, producer):
        state['producer'] = producer
        state['reads'] += 1
        return current.model_copy(update={'request': command})

    async def fetchrow(sql, *args):
        if sql.startswith('SELECT * FROM l08_orders'):
            assert 'FOR UPDATE' in sql
            return order
        if sql.startswith('SELECT * FROM l13_money_operations'):
            row = state['operations'].get(args[0])
            if row is not None and len(args) > 1:
                binding = json.loads(row['request'])
                if (row['order_id'], binding['actor_id'], binding['organization_id'], row['kind']) != args[1:]:
                    return None
            return row
        if 'FROM l13_dispute_release_decisions d' in sql:
            return state.get('dispute_release_decision')
        if sql.startswith('SELECT * FROM l13_money_callbacks'):
            return state['callbacks'].get(args[0])
        if sql.lstrip().startswith('SELECT a.id,a.route'):
            return {'id': payment_id, 'route': 'card'}
        if 'SELECT d.event_id,d.payload,d.signature' in sql:
            return next((dict(event_id=event, payload=payload, signature=signature)
                         for event, operation, sequence, payload, signature in state['declines']
                         if operation == args[0] and sequence > args[1]
                         and not any(key == operation and pending >= sequence
                                     for _, key, pending in state['held_pending'])), None)
        if 'FROM l13_release_recovery_confirmations' in sql:
            assert 'p.sequence>=c.sequence' in sql
            return next((proof for proof in reversed(tuple(state['confirmations'].values()))
                         if proof['operation_id'] == args[0] and proof['sequence'] > args[1]
                         and not any(operation == args[0] and sequence >= proof['sequence']
                                     for _, operation, sequence in state['held_pending'])), None)
        if sql.startswith('SELECT * FROM l13_order_quotes'):
            return {'quote_revision': 2, 'snapshot': state['snapshot']}
        if sql.lstrip().startswith('INSERT INTO l13_money_operations'):
            assert 'ON CONFLICT(id) DO NOTHING' in sql
            if args[0] in state['operations']:
                return None
            row = dict(zip(('id', 'order_id', 'kind', 'request', 'money', 'amount_minor', 'fee_minor', 'next_actor', 'next_review_at'), args))
            row.update(state='pending', revision=1, sequence=0)
            state['operations'][args[0]] = row
            return row
        if sql.lstrip().startswith('UPDATE l13_money_operations'):
            assert 'clock_timestamp()<$5' in sql
            if args[4] is not None and state.get('database_now', now) >= args[4]:
                return None
            row = state['operations'][args[0]]
            row.update(state=args[1], sequence=args[2], revision=row['revision'] + 1, recognized_fee_minor=args[3])
            return row
        raise AssertionError(sql)

    async def execute(sql, *args):
        if sql.startswith('UPDATE l08_orders SET financial_revision'):
            order['financial_revision'] = order.get('financial_revision', 0) + 1
            return
        if 'pg_advisory_xact_lock' in sql:
            return
        if 'INSERT INTO l24_journal_refund_receipts' in sql:
            state.setdefault('refund_receipts', []).append(args)
        elif 'INSERT INTO l13_job_fee_receivables' in sql:
            assert 'ON CONFLICT(collection_key) DO NOTHING' in sql
            state['receivables'].setdefault(args[0], args[1:])
        elif 'INSERT INTO l13_journal_postings' in sql:
            state['postings'].append(args)
        elif 'INSERT INTO l13_movement_origins' in sql:
            state['origins'].append(args)
        elif 'INSERT INTO l13_money_callbacks' in sql:
            state['callbacks'][args[0]] = {'digest': args[2], 'result': json.loads(args[3])}
        elif 'INSERT INTO l13_release_recovery_checks' in sql:
            state['release_checks'].add(args[0])
        elif 'INSERT INTO l13_release_recovery_pending' in sql:
            state['held_pending'].append(args)
        elif 'INSERT INTO l13_release_recovery_declines' in sql:
            state['declines'].append(args)
        elif 'INSERT INTO l13_release_recovery_confirmations' in sql:
            state['confirmations'][args[0]] = dict(zip(
                ('event_id', 'operation_id', 'sequence', 'payload', 'signature'), args,
            ))
        elif 'INSERT INTO l13_money_reconciliations' in sql:
            state['reconciliations'].append(args)
        else:
            raise AssertionError(sql)

    async def fetchval(sql, *args):
        if 'FROM l13_dispute_hold_receipts' in sql:
            assert args == (order['id'],)
            return state.get('dispute_held', False)
        if 'FROM l13_job_fee_receivables' in sql:
            row = state['receivables'].get(args[0])
            return row[2] if row else None
        if 'FROM l13_release_recovery_confirmations opposite' in sql:
            outcomes = ((proof['operation_id'], proof['sequence']) for proof in state['confirmations'].values())
        elif 'FROM l13_release_recovery_declines opposite' in sql:
            outcomes = ((key, declined) for _, key, declined, _, _ in state['declines'])
        else:
            outcomes = None
        if outcomes is not None:
            operation, sequence = args
            return any(key == operation and outcome_sequence >= sequence
                       and not any(pending_key == key and pending > outcome_sequence
                                   for _, pending_key, pending in state['held_pending'])
                       for key, outcome_sequence in outcomes)
        if 'FROM l13_release_recovery_pending' in sql:
            operation, sequence = args
            return any(key == operation and pending >= sequence for _, key, pending in state['held_pending'])
        if 'INSERT INTO l24_legacy_release_receipts' in sql:
            if state.get('legacy_origin'):
                state['legacy_binding'] = args
                return True
            return False
        if 'l24_custody_operations' in sql and 'revision=$2' in sql and state.get('non_custody_source'):
            return None
        if 'l24_custody_' in sql:
            if 'refund_custody' in state:
                return state['refund_custody']
            if state.get('missing_custody') or (
                state.get('missing_custody_origin') and 'JOIN l24_custody_origins' in sql
            ):
                return None
            recipient = state.get('custody_recipient', str(order['buyer_id']))
            return dict(
                proof={'source': 'approved_proof', 'recipient': recipient,
                       'signed_handoff': state.get('signed_delegate', False)},
                operation_id=str(request.source_id), receipt_id=str(request.source_id),
                revision=request.source_revision, state='received', held=False,
                watch_id=str(order['watch_id']), watch_revision=1,
                policy_revision=state.get('receipt_policy', 7) if 'operations' in sql else 7,
                quote_id=str(order['quote_id']), quote_revision=request.quote_revision,
                custodian=recipient, to_actor=recipient,
                from_actor=str(order['seller_id']), buyer_received_at=current.received_at.isoformat(),
                last_receipt_at=current.received_at.isoformat(),
                accepted_window_hours=state.get('custody_hours', 72 if current.private_sale else 168),
                dispute_deadline=(current.received_at + timedelta(
                    hours=state.get('custody_hours', 72 if current.private_sale else 168),
                )).isoformat(),
            )
        if sql.startswith('SELECT posted_at FROM l13_journal_groups'):
            return state.get('payment_posted_at', now - timedelta(days=4))
        if sql.startswith('SELECT operator_id FROM l13_payment_recovery_assignments'):
            return state.get('operator_id', current.responsible_actor_id)
        if sql.startswith('SELECT COALESCE(sum(amount_minor),0)'):
            return sum(row['amount_minor'] for row in state['operations'].values() if row['kind'] == 'refund' and row['state'] == 'confirmed')
        if sql == 'SELECT clock_timestamp()':
            return now
        if 'r.operation_id=$1' in sql:
            release_check = 'JOIN l13_release_recovery_checks' in sql
            return any(operation == args[0] and event not in state['resolved']
                       and (event in state['release_checks']) == release_check
                       for event, operation, _, _ in state['reconciliations'])
        if sql.startswith('SELECT 1 FROM l13_money_reconciliations'):
            return any(record[0] not in state['resolved'] for record in state['reconciliations'])
        raise AssertionError(sql)

    async def fetch(sql, *args):
        if 'l13_money_reconciliations_active' in sql:
            return [dict(event_id=event, operation_id=operation, recoverable=event in state['release_checks'])
                    for event, operation, order_id, _ in state['reconciliations']
                    if order_id == args[0] and event not in state['resolved']]
        return [row for row in state['operations'].values() if row['state'] != 'declined']

    async def executemany(sql, rows):
        if 'l13_release_recovery_resolutions' in sql:
            state['resolved'].update(row[0] for row in rows)
        else:
            state['entries'].extend(rows)

    async def enqueue(tx, event, destinations):
        state['events'].append(event)

    monkeypatch.setattr(kernel, 'enqueue', enqueue)
    tx = SimpleNamespace(fetchrow=fetchrow, fetchval=fetchval, execute=execute, fetch=fetch, executemany=executemany,
                         transaction=nullcontext)
    return SimpleNamespace(contract=contract, kernel=kernel, now=now, order=order, request=request,
                           current=current, state=state, reader=reader, tx=tx)


async def reserve(case, request=None):
    request = request or case.request
    if request.kind == 'release' and request.release_amounts is None:
        money = case.current.money
        fee = 0 if case.current.fee_already_collected else money.seller_commission_minor
        request.release_amounts = case.contract.ReleaseAmounts(gross_minor=request.amount_minor,
            business_fee_minor=fee, buyer_fee_minor=money.buyer_fee_minor,
            shipping_minor=money.shipping_minor, tax_minor=money.tax_minor,
            transfer_minor=request.amount_minor - fee - money.buyer_fee_minor - money.shipping_minor - money.tax_minor)
    return await case.kernel.reserve(case.tx, request or case.request, case.reader, producer='trust' if case.order['order_kind'] == 'sale' else 'service-operations')


async def deliver(case, request=None, **changes):
    from bt_contracts.orders.payments.signatures import sign
    body = case.contract.MovementCallback(event_id=uuid4(), request=request or case.request,
        **({'outcome': 'confirmed', 'sequence': 1} | changes))
    raw = body.model_dump_json().encode()
    return await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader), raw


@pytest.mark.asyncio
async def test_reserve_lost_response_restart_lookup_and_once_only_balanced_refund(ledger):
    case = ledger
    first = await reserve(case)
    assert first['state'] == 'pending' and not case.state['postings']
    assert await reserve(case) == first
    assert await case.kernel.lookup(case.tx, case.request, case.reader, producer='trust' if case.order['order_kind'] == 'sale' else 'service-operations') == first
    confirmed, raw = await deliver(case)
    from bt_contracts.orders.payments.signatures import sign
    assert await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader) == confirmed
    assert (await deliver(case, sequence=99, outcome='declined'))[0] == confirmed
    assert len(case.state['postings']) == 1
    assert sum(row[2] for row in case.state['entries']) == 0
    assert {row[2] for row in case.state['entries']} == {515000, -500000, -15000}
    assert len(case.state['events']) == 2


@pytest.mark.asyncio
async def test_unknown_refunds_reserve_same_cap_and_decline_frees_it(ledger):
    case = ledger
    await reserve(case)
    second = case.request.model_copy(update={'operation_id': uuid4(), 'amount_minor': 1})
    with pytest.raises(PublicError, match='refund_limit'):
        await reserve(case, second)
    await deliver(case, outcome='pending')
    with pytest.raises(PublicError, match='refund_limit'):
        await reserve(case, second)
    await deliver(case, outcome='declined', sequence=2)
    assert (await reserve(case, second))['state'] == 'pending'


@pytest.mark.asyncio
@pytest.mark.parametrize('offset,allowed', [(-1, False), (0, False), (1, True)])
async def test_policy_validity_before_equal_after(ledger, offset, allowed):
    case = ledger
    case.current.valid_until = case.now + timedelta(seconds=offset)
    if allowed:
        await reserve(case)
    else:
        with pytest.raises(PublicError, match='money_policy_stale'):
            await reserve(case)
        assert not case.state['operations']


@pytest.mark.asyncio
async def test_revoked_cross_scope_conflicting_and_stale_requests(ledger):
    case = ledger
    with pytest.raises(PublicError, match='stale_revision'):
        await reserve(case, case.request.model_copy(update={'expected_revision': 2}))
    with pytest.raises(PublicError, match='money_recipient_mismatch'):
        await reserve(case, case.request.model_copy(update={'recipient_id': uuid4()}))
    await reserve(case)
    with pytest.raises(PublicError, match='money_operation_conflict'):
        await reserve(case, case.request.model_copy(update={'amount_minor': 1}))
    case.current.permitted = False
    with pytest.raises(PublicError, match='money_permission_denied'):
        await case.kernel.lookup(case.tx, case.request, case.reader, producer='trust' if case.order['order_kind'] == 'sale' else 'service-operations')
    assert case.state['reads'] == 5


@pytest.mark.asyncio
async def test_missing_and_timed_out_policy_never_reserves(ledger):
    case = ledger
    with pytest.raises(PublicError, match='money_policy_unavailable'):
        await case.kernel.reserve(case.tx, case.request)

    async def timeout(tx, request, producer):
        raise TimeoutError

    with pytest.raises(PublicError, match='money_policy_unavailable'):
        await case.kernel.reserve(case.tx, case.request, timeout, producer='trust')
    assert not case.state['operations']


def collection(case, kind='failed_authentication'):
    method_id = uuid4()
    method = dict(id=method_id, payer_id=case.order['seller_id'], organization_id=case.order['organization_id'],
                  route='card', reference='SIM-METHOD-' + str(method_id))
    return case.contract.Movement.model_validate(case.request.model_dump() | dict(operation_id=uuid4(), kind=kind,
        recipient_id=case.order['seller_id'], method=method, destination=None, original_payment_attempt_id=None, amount_minor=27000 if kind == 'failed_authentication' else 25000))


@pytest.mark.asyncio
async def test_unknown_seller_charge_blocks_return_not_buyer_refund(ledger):
    case = ledger
    charge = collection(case)
    await reserve(case, charge)
    status = await case.kernel.failed_return_status(case.tx, charge, case.reader, producer='trust' if case.order['order_kind'] == 'sale' else 'service-operations')
    assert status == dict(return_allowed=False, publication_restricted=True, buyer_refund_blocked=False, collection_state='pending')
    assert (await reserve(case))['amount_minor'] == 500000
    await deliver(case, charge)
    assert not (await case.kernel.failed_return_status(case.tx, charge, case.reader, producer='trust' if case.order['order_kind'] == 'sale' else 'service-operations'))['return_allowed']
    case.current.custody_instruction_id = uuid4()
    assert (await case.kernel.failed_return_status(case.tx, charge, case.reader, producer='trust' if case.order['order_kind'] == 'sale' else 'service-operations'))['return_allowed']
    with pytest.raises(PublicError, match='fee_already_reserved'):
        await reserve(case, collection(case))
    assert sum(row[2] for row in case.state['entries']) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['service_job', 'customization_job'])
async def test_full_job_refund_is_gross_and_business_fee_collected_separately_once(ledger, kind):
    case = ledger
    money = economics(kind)
    case.current.money = case.current.money.model_validate(money)
    case.order.update(order_kind=kind, total_minor=500000)
    case.state['snapshot'].update({key: value for key, value in money.items() if key not in {'order_kind', 'refundable_max_minor'}})
    key = f'job-fee:{case.request.order_id}:{case.request.quote_id}'
    first = case.request.model_copy(update={'amount_minor': 200000})
    second = case.request.model_copy(update={'operation_id': uuid4(), 'amount_minor': 300000})
    with pytest.raises(PublicError, match='retained_money_mismatch'):
        await case.kernel.reserve(case.tx, first, case.reader, producer='service-operations',
                                  refund_fee=(key, 1))
    assert not case.state['operations'] and not case.state['receivables']
    for refund in (first, second, first):
        await case.kernel.reserve(case.tx, refund, case.reader, producer='service-operations',
                                  refund_fee=(key, 25000))
    assert case.state['receivables'] == {key: (case.request.order_id, case.request.quote_id, 25000)}
    assert not case.state['postings']
    for refund in (first, second):
        refunded, _ = await deliver(case, refund)
        assert refunded['amount_minor'] == refund.amount_minor
    charge = collection(case, 'job_fee')
    await reserve(case, charge)
    assert len(case.state['postings']) == 2
    await deliver(case, charge)
    assert len(case.state['postings']) == 3
    assert [row[2] for row in case.state['entries'] if row[1] == 'simulated_clearing'] == [-200000, -300000, 25000]
    with pytest.raises(PublicError, match='fee_already_reserved'):
        await reserve(case, collection(case, 'job_fee'))


@pytest.mark.asyncio
@pytest.mark.parametrize('offset,allowed', [(-1, True), (0, True), (1, False)])
async def test_release_receipt_window_boundary(ledger, offset, allowed):
    case = ledger
    release = case.request.model_copy(update={'kind': 'release', 'amount_minor': 515000, 'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None, 'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']})})
    case.current.window_ends_at = case.now + timedelta(seconds=offset)
    if not allowed:
        with pytest.raises(PublicError, match='release_prerequisites_required'):
            await reserve(case, release)
    else:
        await reserve(case, release)
        await deliver(case, release)
        assert sum(row[2] for row in case.state['entries']) == 0
        assert {row[1]: row[2] for row in case.state['entries']} == {'buyer_held': 515000, 'simulated_clearing': -475000, 'fee_income': -40000}
        with pytest.raises(PublicError, match='refund_limit'):
            await reserve(case, case.request.model_copy(update={'operation_id': uuid4()}))


@pytest.mark.asyncio
async def test_held_or_unreceived_release_and_wrong_retained_money_deny(ledger):
    case = ledger
    release = case.request.model_copy(update={'kind': 'release', 'amount_minor': 515000, 'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None, 'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']})})
    case.current.hold = True
    with pytest.raises(PublicError, match='release_prerequisites_required'):
        await reserve(case, release)
    case.current.hold = False
    case.current.received_at = None
    with pytest.raises(PublicError, match='release_prerequisites_required'):
        await reserve(case, release)
    case.state['snapshot']['price_minor'] = 1
    with pytest.raises(PublicError, match='retained_money_mismatch'):
        await reserve(case)


@pytest.mark.asyncio
async def test_forged_or_changed_signed_callbacks_and_reordering(ledger):
    case = ledger
    await reserve(case)
    _, raw = await deliver(case, outcome='pending', sequence=2)
    from bt_contracts.orders.payments.signatures import sign
    with pytest.raises(PublicError, match='signature_invalid'):
        await case.kernel.settle(case.tx, raw, '0' * 64)
    assert (await deliver(case, sequence=1))[0]['state'] == 'pending'
    changed = case.contract.MovementCallback.model_validate_json(raw)
    changed.outcome = 'confirmed'
    wire = changed.model_dump_json().encode()
    with pytest.raises(PublicError, match='money_callback_conflict'):
        await case.kernel.settle(case.tx, wire, sign(wire), reader=case.reader)
    changed.event_id = uuid4()
    changed.request.amount_minor = 1
    wire = changed.model_dump_json().encode()
    with pytest.raises(PublicError, match='money_operation_conflict'):
        await case.kernel.settle(case.tx, wire, sign(wire), reader=case.reader)
    assert not case.state['postings']


@pytest.mark.parametrize('value', [True, 1.5, '500000', -1, 18000000000001])
def test_money_uses_bounded_integer_cents(ledger, value):
    with pytest.raises(ValidationError):
        ledger.contract.Movement.model_validate(ledger.request.model_dump() | {'amount_minor': value})


@pytest.mark.asyncio
async def test_partial_decision_cap_counts_all_pending_and_confirmed_requests(ledger):
    case = ledger
    case.current.permitted_refund_minor = 100000
    partial = case.request.model_copy(update={'amount_minor': 100000})
    await reserve(case, partial)
    await deliver(case, partial)
    with pytest.raises(PublicError, match='refund_limit'):
        await reserve(case, partial.model_copy(update={'operation_id': uuid4()}))


@pytest.mark.asyncio
@pytest.mark.parametrize('collected', [False, True])
async def test_release_fee_flag_must_match_this_journal(ledger, collected):
    case = ledger
    if collected:
        charge = collection(case)
        await reserve(case, charge)
        await deliver(case, charge)
    case.current.fee_already_collected = not collected
    release = case.request.model_copy(update={'operation_id': uuid4(), 'kind': 'release',
        'amount_minor': 515000, 'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None, 'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']})})
    with pytest.raises(PublicError, match='fee_collection_binding_mismatch'):
        await reserve(case, release)
    case.current.fee_already_collected = collected
    release.release_amounts = None
    await reserve(case, release)
    await deliver(case, release)
    release_entries = [row for row in case.state['entries'] if row[0] == release.operation_id]
    assert {row[1]: row[2] for row in release_entries}['fee_income'] == (-15000 if collected else -40000)


@pytest.mark.asyncio
async def test_late_conflicting_refund_is_durable_review_and_blocks_new_money(ledger):
    case = ledger
    await reserve(case)
    await deliver(case, outcome='declined')
    value, raw = await deliver(case, sequence=2)
    assert value['state'] == 'declined' and value['pending_reason'] == 'reconciliation_required'
    assert not case.state['postings'] and len(case.state['reconciliations']) == 1
    from bt_contracts.orders.payments.signatures import sign
    assert await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader) == value
    assert (await case.kernel.lookup(case.tx, case.request, case.reader, producer='trust' if case.order['order_kind'] == 'sale' else 'service-operations'))['pending_reason'] == 'reconciliation_required'
    with pytest.raises(PublicError, match='money_reconciliation_required'):
        await reserve(case, case.request.model_copy(update={'operation_id': uuid4()}))


@pytest.mark.asyncio
async def test_non_ascii_signature_and_stream_bound(ledger):
    from bt_contracts.orders.payments.signatures import callback_bytes
    case = ledger
    with pytest.raises(PublicError, match='signature_invalid'):
        await case.kernel.settle(case.tx, b'{}', 'ع' * 64)

    async def chunks():
        yield b'a' * 8192
        yield b'b'
        raise AssertionError('The bounded reader must stop')

    with pytest.raises(PublicError, match='callback_too_large'):
        await callback_bytes(SimpleNamespace(stream=chunks))


def test_deterministic_examples_parse_as_the_published_contract(ledger):
    from pathlib import Path
    fixture = json.loads((Path(__file__).resolve().parents[4] /
        'packages/contracts-orders/journal/fixtures/movements-v3.json').read_text())
    contract = ledger.contract
    request = contract.Movement.model_validate(fixture['request'])
    proof = contract.CurrentAuthority.model_validate(fixture['authority'])
    assert proof.request == request
    assert {case['case'] for case in fixture['cases']} == {'success', 'denied', 'stale', 'lost_response'}
    for example in fixture['cases']:
        contract.Movement.model_validate(fixture['request'] | example['request_changes'])


@pytest.mark.asyncio
async def test_refund_original_route_and_immutable_destination(ledger):
    case = ledger
    wrong_attempt = case.request.model_copy(update={'original_payment_attempt_id': uuid4()})
    with pytest.raises(PublicError, match='refund_original_payment_required'):
        await reserve(case, wrong_attempt)
    wrong_route = case.request.model_copy(update={'destination': case.request.destination.model_copy(update={'route': 'omt'})})
    with pytest.raises(PublicError, match='refund_original_payment_required'):
        await reserve(case, wrong_route)
    await reserve(case)
    redirected = case.request.model_copy(update={'destination': case.request.destination.model_copy(update={'revision': 2})})
    with pytest.raises(PublicError, match='money_operation_conflict'):
        await reserve(case, redirected)


@pytest.mark.asyncio
async def test_pending_refund_prevents_release_and_pending_collection_prevents_fee_deduction(ledger):
    case = ledger
    await reserve(case, case.request.model_copy(update={'amount_minor': 100000}))
    release = case.request.model_copy(update={'operation_id': uuid4(), 'kind': 'release', 'amount_minor': 415000,
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']})})
    with pytest.raises(PublicError, match='money_reconciliation_required'):
        await reserve(case, release)
    await deliver(case, case.request.model_copy(update={'amount_minor': 100000}), outcome='declined')
    await reserve(case, collection(case))
    release.amount_minor = 515000
    with pytest.raises(PublicError, match='money_reconciliation_required'):
        await reserve(case, release)


@pytest.mark.asyncio
async def test_authenticated_producer_scope_is_passed_and_enforced(ledger):
    case = ledger
    with pytest.raises(PublicError, match='money_producer_denied'):
        await case.kernel.reserve(case.tx, case.request, case.reader, producer='service-operations')
    assert case.state['producer'] == 'service-operations'
    assert not case.state['operations']
    with pytest.raises(PublicError, match='money_policy_unavailable'):
        await case.kernel.reserve(case.tx, case.request, case.reader)


@pytest.mark.asyncio
async def test_same_operation_retry_keeps_durable_reconciliation_reason(ledger):
    case = ledger
    await reserve(case)
    await deliver(case, outcome='declined')
    await deliver(case, sequence=2)
    assert (await reserve(case))['pending_reason'] == 'reconciliation_required'


@pytest.mark.asyncio
@pytest.mark.parametrize('kind,gross,fee', [('sale', 515000, 40000), ('service_job', 500000, 25000), ('customization_job', 500000, 25000)])
async def test_signed_release_binds_gross_deductions_and_actual_transfer(ledger, kind, gross, fee):
    case = ledger
    money = economics(kind)
    case.current.money = case.current.money.model_validate(money)
    case.order.update(order_kind=kind, total_minor=gross)
    case.state['snapshot'].update({key: value for key, value in money.items() if key not in {'order_kind', 'refundable_max_minor'}})
    release = case.request.model_copy(update={'kind': 'release', 'amount_minor': gross,
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']})})
    reserved = await reserve(case, release)
    assert reserved['release_amounts']['gross_minor'] == gross
    assert reserved['release_amounts']['transfer_minor'] == gross - fee
    wrong = release.release_amounts.model_copy(update={'business_fee_minor': 24999,
        'transfer_minor': gross - fee + 1})
    release.release_amounts = wrong
    from bt_contracts.orders.payments.signatures import sign
    callback = case.contract.MovementCallback(event_id=uuid4(), request=release, outcome='confirmed', sequence=1)
    raw = callback.model_dump_json().encode()
    with pytest.raises(PublicError, match='money_operation_conflict'):
        await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader)
    release.release_amounts = case.contract.ReleaseAmounts.model_validate(reserved['release_amounts'])
    confirmed, _ = await deliver(case, release)
    assert confirmed['release_amounts'] == reserved['release_amounts']
    assert next(row[2] for row in case.state['entries'] if row[1] == 'simulated_clearing') == -(gross - fee)
    assert sum(row[2] for row in case.state['entries']) == 0
    release.operation_id = uuid4()
    release.release_amounts = wrong
    case.state['operations'].clear()
    with pytest.raises(PublicError, match='release_amounts_mismatch'):
        await reserve(case, release)


@pytest.mark.asyncio
async def test_every_callback_including_old_receipt_preserves_unresolved_review(ledger):
    case = ledger
    await reserve(case)
    _, declined_raw = await deliver(case, outcome='declined')
    await deliver(case, sequence=2)
    subsequent, raw = await deliver(case, sequence=3, outcome='pending')
    assert subsequent['state'] == 'declined'
    assert subsequent['pending_reason'] == 'reconciliation_required'
    from bt_contracts.orders.payments.signatures import sign
    for receipt in (raw, declined_raw):
        value = await case.kernel.settle(case.tx, receipt, sign(receipt), reader=case.reader)
        assert value['pending_reason'] == 'reconciliation_required'
    assert len(case.state['reconciliations']) == 1
    assert not case.state['postings']


def test_release_breakdown_is_required_and_balanced(ledger):
    case = ledger
    release = case.request.model_dump() | {'kind': 'release', 'original_payment_attempt_id': None}
    with pytest.raises(ValidationError):
        case.contract.Movement.model_validate(release)
    with pytest.raises(ValidationError):
        case.contract.ReleaseAmounts(gross_minor=515000, business_fee_minor=25000,
            buyer_fee_minor=15000, shipping_minor=0, tax_minor=0, transfer_minor=475001)


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['refund', 'release'])
async def test_current_readiness_after_reserved_and_confirmed_movement(ledger, kind):
    case = ledger
    initial = await case.kernel.financial_readiness(case.tx, case.order['id'])
    assert initial['state'] == 'paid_held' and initial['held_minor'] == 515000
    request = case.request
    if kind == 'release':
        request = request.model_copy(update={'kind': 'release', 'amount_minor': 515000,
            'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
            'destination': request.destination.model_copy(update={'owner_id': case.order['seller_id']})})
    await reserve(case, request)
    pending = await case.kernel.financial_readiness(case.tx, case.order['id'])
    assert pending['state'] == 'pending' and pending['revision'] > initial['revision']
    assert pending['movement_status'] == kind + '_pending'
    with pytest.raises(PublicError, match='financial_readiness_upgrade_required'):
        await case.kernel.current_paid_fact(case.tx, case.order['id'], version=2)
    await deliver(case, request)
    final = await case.kernel.financial_readiness(case.tx, case.order['id'])
    assert final['held_minor'] == 0 and final['reserved_minor'] == 0
    assert final['movement_status'] == ('refunded' if kind == 'refund' else 'released')
    assert final['state'] == 'unpaid' and final['revision'] > pending['revision']
    with pytest.raises(PublicError, match='financial_readiness_upgrade_required'):
        await case.kernel.current_paid_fact(case.tx, case.order['id'])


@pytest.mark.asyncio
async def test_full_watch_refund_recognizes_buyer_fee_without_seller_transfer(ledger):
    case = ledger
    partial = case.request.model_copy(update={'amount_minor': 100000})
    await reserve(case, partial)
    await deliver(case, partial)
    final = case.request.model_copy(update={'operation_id': uuid4(), 'amount_minor': 400000})
    await reserve(case, final)
    await deliver(case, final)
    charge = collection(case)
    await reserve(case, charge)
    await deliver(case, charge)
    entries = case.state['entries']
    assert sum(row[2] for row in entries if row[1] == 'buyer_held') == 515000
    assert sum(row[2] for row in entries if row[1] == 'fee_income') == -40000
    assert sum(row[2] for row in entries) == 0
    assert len(case.state['postings']) == 3


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['service_job', 'customization_job'])
async def test_job_refund_removes_readiness_and_duplicate_keeps_revision(ledger, kind):
    case = ledger
    money = economics(kind)
    case.current.money = case.current.money.model_validate(money)
    case.order.update(order_kind=kind, total_minor=500000)
    case.state['snapshot'].update({key: value for key, value in money.items() if key not in {'order_kind', 'refundable_max_minor'}})
    await reserve(case)
    _, raw = await deliver(case)
    final = await case.kernel.financial_readiness(case.tx, case.order['id'])
    assert final['held_minor'] == 0 and final['state'] == 'unpaid'
    from bt_contracts.orders.payments.signatures import sign
    await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader)
    assert await case.kernel.financial_readiness(case.tx, case.order['id']) == final
    with pytest.raises(PublicError, match='financial_readiness_upgrade_required'):
        await case.kernel.current_paid_fact(case.tx, case.order['id'], version=2)


@pytest.mark.asyncio
@pytest.mark.parametrize('changed', [False, True])
async def test_payment_recovery_overlays_current_funds_without_rewriting_receipt(ledger, modules, changed):
    case = ledger
    processor = modules('o03_processor', 'services/orders/modules/payments/processor.py')
    receipt = {'paid': True, 'status': 'succeeded'}
    async def fetchval(sql, *args):
        assert 'l13_money_reconciliations' in sql
        return changed
    case.tx.fetchval = fetchval
    case.order['financial_revision'] = 2
    value = await processor.current_payment_result(case.tx, case.order['id'], receipt)
    assert value['paid'] is (not changed)
    assert value['payment_revision'] == 5
    assert receipt == {'paid': True, 'status': 'succeeded'}


@pytest.mark.asyncio
@pytest.mark.parametrize('state', ['payment_unknown', 'expired_fenced'])
async def test_unknown_original_payment_stays_pending(ledger, state):
    ledger.order['state'] = state
    value = await ledger.kernel.financial_readiness(ledger.tx, ledger.order['id'])
    assert value['state'] == 'pending' and value['held_minor'] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize('release_review', [False, True])
@pytest.mark.parametrize('assigned', [True, False])
@pytest.mark.parametrize('outcome', ['pending', 'confirmed'])
@pytest.mark.parametrize('newer', [False, True])
@pytest.mark.parametrize('sequence', [1, 3])
async def test_late_checkout_confirmation_fences_expiry_and_current_money(ledger, modules, monkeypatch, newer, sequence, outcome, assigned, release_review):
    case = ledger
    processor = modules('o03_checkout_processor', 'services/orders/modules/payments/processor.py')
    clock = modules('o03_clock', 'services/orders/runtime/service_app/payment_clock.py')
    case.order.update(state='payment_unknown', deadline=case.now - timedelta(seconds=1))
    attempt = dict(id=uuid4(), order_id=case.order['id'], buyer_id=case.order['buyer_id'],
        quote_id=case.order['quote_id'], quote_revision=2, route='card', currency='USD',
        total_minor=515000, state='declined', sequence=2, created_at=case.now)
    attempt['reference'] = 'SIM-' + str(attempt['id'])
    from bt_contracts.orders.payments import PaymentCallback
    body = PaymentCallback(event_id=uuid4(), attempt_id=attempt['id'], outcome=outcome, sequence=sequence,
        **{k: attempt[k] for k in ('order_id','buyer_id','quote_id','quote_revision','route','reference','currency','total_minor')})
    prior_review = (uuid4(), uuid4(), case.order['id'], case.current.responsible_actor_id)
    if release_review:
        case.state['reconciliations'].append(prior_review)
        case.state['release_checks'].add(prior_review[0])
    original_reviews = list(case.state['reconciliations'])
    receipts = {}
    original_fetchrow, original_execute, original_fetchval = case.tx.fetchrow, case.tx.execute, case.tx.fetchval

    async def fetchrow(sql, *args):
        if 'FROM l13_payment_callbacks' in sql:
            return receipts.get(args[0])
        if 'FROM l13_payment_attempts' in sql:
            return attempt
        if "SET state='held'" in sql:
            attempt.update(state='held', sequence=max(attempt['sequence'], args[1]))
            return attempt
        return await original_fetchrow(sql, *args)

    async def execute(sql, *args):
        if 'INSERT INTO l13_payment_callbacks' in sql:
            receipts[args[0]] = {'digest': args[2], 'outcome': json.loads(args[3])}
            return
        await original_execute(sql, *args)

    async def fetchval(sql, *args):
        if 'created_at,id' in sql:
            return newer
        if 'AND attempt_id=$2' in sql:
            return any(record[1] == args[1] for record in case.state['reconciliations'])
        if 'SELECT EXISTS' in sql:
            return bool(case.state['reconciliations'])
        return await original_fetchval(sql, *args)

    case.tx.fetchrow, case.tx.execute, case.tx.fetchval = fetchrow, execute, fetchval
    monkeypatch.setattr(processor, 'enqueue', case.kernel.enqueue)
    if not assigned:
        case.state['operator_id'] = None
        with pytest.raises(PublicError, match='recovery_assignment_unavailable'):
            await processor.process(case.tx, body, 'late-result')
        assert not receipts and case.state['reconciliations'] == original_reviews
        assert attempt['state'] == 'declined'
        return
    value = await processor.process(case.tx, body, 'late-result')
    assert case.state['reconciliations'][-1][4] == case.current.responsible_actor_id
    assert case.state['reconciliations'][-1][4] != case.order['buyer_id']
    assert value['code'] == 'reconciliation_required' and not value['paid']
    assert attempt['state'] == 'held'
    assert clock.expiry_decision(case.order, [attempt], case.now) == 'hold'
    assert (await case.kernel.financial_readiness(case.tx, case.order['id']))['movement_status'] == 'reconciliation'
    with pytest.raises(PublicError, match='money_reconciliation_required'):
        await reserve(case)
    assert await processor.process(case.tx, body, 'retry') == value
    assert len(case.state['reconciliations']) == len(original_reviews) + 1
    assert not case.state['postings']


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['refund', 'release', 'failed_authentication', 'job_fee'])
async def test_newer_uncertainty_after_decline_preserves_receipt_and_blocks_replacement(ledger, kind):
    case = ledger
    request = case.request
    if kind == 'job_fee':
        money = economics('service_job')
        case.current.money = case.current.money.model_validate(money)
        case.order.update(order_kind='service_job', total_minor=500000)
        case.state['snapshot'] = {key: value for key, value in money.items()
                                  if key not in {'order_kind', 'refundable_max_minor'}}
    if kind in {'failed_authentication', 'job_fee'}:
        request = collection(case, kind)
    elif kind == 'release':
        request = request.model_copy(update={'kind': 'release', 'amount_minor': 515000,
            'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
            'destination': request.destination.model_copy(update={'owner_id': case.order['seller_id']})})
    await reserve(case, request)
    declined, declined_raw = await deliver(case, request, outcome='declined', sequence=2)
    assert declined['state'] == 'declined'
    assert declined['pending_reason'] is None
    declined_receipts = dict(case.state['callbacks'])
    final_row = dict(case.state['operations'][request.operation_id])
    revision = case.order['financial_revision']
    value, raw = await deliver(case, request, outcome='pending', sequence=3)
    assert value == declined | {'pending_reason': 'reconciliation_required'}
    assert case.state['operations'][request.operation_id] == final_row
    assert case.order['financial_revision'] == revision + 1
    assert len(case.state['reconciliations']) == 1
    assert not case.state['postings'] and not case.state['entries']
    producer = 'trust' if case.order['order_kind'] == 'sale' else 'service-operations'
    assert await case.kernel.lookup(case.tx, request, case.reader, producer=producer) == value
    assert await reserve(case, request) == value
    with pytest.raises(PublicError, match='money_reconciliation_required'):
        await reserve(case, request.model_copy(update={'operation_id': uuid4()}))
    from bt_contracts.orders.payments.signatures import sign
    for receipt in (raw, declined_raw):
        assert await case.kernel.settle(case.tx, receipt, sign(receipt), reader=case.reader) == value
    assert (await deliver(case, request, outcome='pending', sequence=4))[0] == value
    assert len(case.state['reconciliations']) == 1
    assert case.order['financial_revision'] == revision + 1
    assert all(case.state['callbacks'][event_id] == receipt
               for event_id, receipt in declined_receipts.items())


@pytest.mark.asyncio
@pytest.mark.parametrize('sequence', [1, 2])
async def test_older_or_equal_pending_after_decline_does_not_create_uncertainty(ledger, sequence):
    case = ledger
    await reserve(case)
    declined, _ = await deliver(case, outcome='declined', sequence=2)
    value, _ = await deliver(case, outcome='pending', sequence=sequence)
    assert value == declined
    assert not case.state['reconciliations']


@pytest.mark.asyncio
@pytest.mark.parametrize('shipping,tax', [(2000, 0), (2000, 300)])
async def test_full_watch_refund_then_settle_remaining_accepted_charges(ledger, shipping, tax):
    case = ledger
    money = economics() | {'shipping_minor': shipping, 'tax_minor': tax,
                           'payable_minor': 515000 + shipping + tax}
    case.current.money = case.current.money.model_validate(money)
    case.order['total_minor'] = money['payable_minor']
    case.state['snapshot'] = {key: value for key, value in money.items()
                              if key not in {'order_kind', 'refundable_max_minor'}}
    await reserve(case)
    await deliver(case)
    assert (await case.kernel.financial_readiness(case.tx, case.order['id']))['held_minor'] == shipping + tax
    charge = collection(case)
    await reserve(case, charge)
    await deliver(case, charge)
    case.current.fee_already_collected = True
    release = case.contract.Movement.model_validate(case.request.model_dump() | {
        'operation_id': uuid4(), 'kind': 'release', 'amount_minor': shipping + tax,
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_dump() | {'owner_id': case.order['seller_id']},
        'release_amounts': dict(gross_minor=shipping + tax, business_fee_minor=0,
            buyer_fee_minor=0, shipping_minor=shipping, tax_minor=tax, transfer_minor=0)})
    case.current.release_ready = False
    case.current.received_at = None
    case.current.window_ends_at = None
    with pytest.raises(PublicError, match='release_prerequisites_required'):
        await reserve(case, release)
    case.current.charges_ready = True
    case.current.hold = True
    with pytest.raises(PublicError, match='release_prerequisites_required'):
        await reserve(case, release)
    case.current.hold = False
    wrong = release.model_copy(update={'amount_minor': shipping + tax + 15000})
    with pytest.raises(PublicError, match='release_amount_mismatch'):
        await reserve(case, wrong)
    pending = await reserve(case, release)
    assert await reserve(case, release) == pending
    confirmed, raw = await deliver(case, release)
    from bt_contracts.orders.payments.signatures import sign
    assert await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader) == confirmed
    postings = [row for row in case.state['entries'] if row[0] == release.operation_id]
    assert {row[1]: row[2] for row in postings} == (
        {'buyer_held': shipping + tax, 'transport_payable': -shipping}
        | ({'tax_payable': -tax} if tax else {}))
    assert sum(row[2] for row in postings) == 0
    assert (await case.kernel.financial_readiness(case.tx, case.order['id']))['held_minor'] == 0
    assert len(case.state['postings']) == 3


@pytest.mark.asyncio
@pytest.mark.parametrize('conflict', [
    None, 'payment', 'decline', 'newer_pending', 'equal_pending', 'decline_after_newer_pending',
])
async def test_hold_opened_after_release_reservation_keeps_original_transfer_pending(ledger, conflict):
    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    case.current.hold = True
    result, raw = await deliver(case, release)
    assert result['state'] == 'pending'
    assert result['pending_reason'] == 'reconciliation_required'
    assert not case.state['postings']
    assert len(case.state['reconciliations']) == 1

    from bt_contracts.orders.payments.signatures import sign
    case.current.hold = False
    assert await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader) == result
    if conflict == 'decline':
        later, declined = await deliver(case, release, sequence=2, outcome='declined')
        assert later == result
        assert await case.kernel.settle(case.tx, declined, sign(declined), reader=case.reader) == result
        event_id, operation_id, sequence, payload, signature = case.state['declines'][0]
        assert operation_id == release.operation_id and sequence == 2
        assert payload == declined and signature == sign(declined)
        assert event_id in case.state['callbacks'] and len(case.state['declines']) == 1
    elif conflict in {'newer_pending', 'equal_pending', 'decline_after_newer_pending'}:
        sequence = 1 if conflict == 'equal_pending' else 2
        later, pending = await deliver(case, release, sequence=sequence, outcome='pending')
        assert later == result
        assert await case.kernel.settle(case.tx, pending, sign(pending), reader=case.reader) == result
        assert len(case.state['held_pending']) == 1
        if conflict == 'decline_after_newer_pending':
            later, _ = await deliver(case, release, sequence=3, outcome='declined')
            assert later == result
    else:
        later, _ = await deliver(case, release, sequence=3)
        assert later == result
    assert not case.state['postings']


    async def recover():
        return await case.kernel.reconcile_movement(
            case.tx, release, case.reader, producer='trust',
            release_guard=None, request_id='test-release-recovery',
        )

    case.current.permitted = False
    with pytest.raises(PublicError, match='money_permission_denied'):
        await recover()
    case.current.permitted = True

    case.current.hold = True
    await recover()
    assert not case.state['postings'] and not case.state['resolved']

    case.current.hold = False
    if conflict == 'decline_after_newer_pending':
        recovered = await recover()
        assert recovered['state'] == 'declined' and recovered['pending_reason'] is None
        assert recovered['operation_id'] == str(release.operation_id)
        assert await recover() == recovered
        assert not case.state['postings'] and len(case.state['resolved']) == 1
        return
    if conflict == 'payment':
        case.state['reconciliations'].append(
            (uuid4(), None, case.order['id'], case.current.responsible_actor_id)
        )
    if conflict:
        await recover()
        assert not case.state['postings'] and not case.state['resolved']
        final = await case.kernel.lookup(case.tx, release, case.reader, producer='trust')
        assert final['state'] == 'pending' and final['pending_reason'] == 'reconciliation_required'
        if conflict not in {'newer_pending', 'equal_pending'}:
            return
        await deliver(case, release, sequence=3)

    recovered = await recover()
    assert recovered["state"] == "confirmed"
    assert await recover() == recovered
    assert len(case.state['postings']) == len(case.state['resolved']) == 1
    assert sum(row[2] for row in case.state['entries']) == 0
    final = await case.kernel.lookup(case.tx, release, case.reader, producer='trust')
    assert final['state'] == 'confirmed' and final['pending_reason'] is None
    assert final['operation_id'] == str(release.operation_id)
    assert (await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader))['state'] == 'pending'


@pytest.mark.asyncio
async def test_late_refund_conflict_survives_release_hold_recovery(ledger):
    case = ledger
    await reserve(case)
    await deliver(case, outcome='declined')
    release = case.request.model_copy(update={
        'operation_id': uuid4(), 'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    case.current.hold = True
    await deliver(case, release)
    assert len(case.state['release_checks']) == 1

    late_refund, _ = await deliver(case, sequence=2)
    assert late_refund['pending_reason'] == 'reconciliation_required'
    await deliver(case, sequence=3)
    assert len(case.state['reconciliations']) == 2
    assert case.state['reconciliations'][-1][1] == case.request.operation_id

    async def clear_guard(tx, movement):
        return False

    case.current.hold = False
    await case.kernel.recover_release(case.tx, release, case.order, actor_id=release.actor_id, reader=case.reader,
                                     release_guard=clear_guard, request_id='test-release-recovery')
    assert not case.state['postings'] and not case.state['resolved']


@pytest.mark.asyncio
async def test_reservation_checks_deadline_after_money_policy_and_before_insert(ledger):
    case = ledger
    checks = []

    def check_expiry(now):
        assert case.state['reads'] == 1
        assert not case.state['operations']
        assert now == case.now
        checks.append(now)
        raise ValueError('expired refund basis')

    with pytest.raises(ValueError, match='expired refund basis'):
        await case.kernel.reserve(case.tx, case.request, case.reader, producer='trust', before_insert=check_expiry)
    assert checks == [case.now]
    assert not case.state['operations'] and not case.state['events']


@pytest.mark.asyncio
@pytest.mark.parametrize('gap', [
    'policy_hold', 'missing_receipt', 'missing_receipt_origin', 'window_open',
    'receipt_before_payment', 'stale_receipt_policy',
])
async def test_signed_release_requires_current_policy_and_immutable_receipt(ledger, gap):
    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)

    async def clear_facade(tx, movement):
        return False

    case.current.hold = gap == 'policy_hold'
    case.state['missing_custody'] = gap == 'missing_receipt'
    case.state['missing_custody_origin'] = gap == 'missing_receipt_origin'
    if gap == 'stale_receipt_policy':
        case.state['receipt_policy'] = 6
    if gap == 'window_open':
        case.state['custody_hours'] = 120
    if gap == 'receipt_before_payment':
        case.state['payment_posted_at'] = case.now
    from bt_contracts.orders.payments.signatures import sign
    raw = case.contract.MovementCallback(
        event_id=uuid4(), request=release, outcome='confirmed', sequence=1,
    ).model_dump_json().encode()
    value = await case.kernel.settle(
        case.tx, raw, sign(raw), reader=case.reader,
        release_guard=clear_facade if gap == 'policy_hold' else None,
    )
    assert value['state'] == 'pending'
    assert value['pending_reason'] == 'reconciliation_required'
    assert not case.state['postings']
    if gap == 'stale_receipt_policy':
        assert (await case.kernel.reconcile_movement(
            case.tx, release, case.reader, producer='trust', release_guard=None,
            request_id='test-stale-policy-recovery',
        ))['state'] == 'pending'
        assert not case.state['postings'] and not case.state['resolved']


@pytest.mark.asyncio
@pytest.mark.parametrize('retained_confirmation', [True, False])
async def test_reassigned_release_uses_current_operator_with_original_signed_movement(ledger, retained_confirmation):
    from bt_contracts.orders.payments.signatures import sign

    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    if retained_confirmation:
        case.current.hold = True
        await deliver(case, release)
        case.current.hold = False

    operator = uuid4()
    async def policy(tx, requested, producer):
        assert requested.model_dump(exclude={'actor_id'}) == release.model_dump(exclude={'actor_id'})
        return case.current.model_copy(update={
            'request': requested, 'responsible_actor_id': operator,
            'permitted': requested.actor_id == operator,
        })

    async def guard(tx, original):
        assert original == release
        return False

    if retained_confirmation:
        for actor in (release.actor_id, operator, operator):
            await case.kernel.recover_release(
                case.tx, release, case.order, actor_id=actor, reader=policy, release_guard=guard,
                request_id='test-reassignment', recovery_actor=actor,
            )
            assert len(case.state['postings']) == int(actor == operator)
    else:
        raw = case.contract.MovementCallback(
            event_id=uuid4(), request=release, outcome='confirmed', sequence=1,
        ).model_dump_json().encode()
        for _ in range(2):
            result = await case.kernel.settle(
                case.tx, raw, sign(raw), reader=policy, release_guard=guard, recovery_actor=operator,
            )
            assert result['state'] == 'confirmed'
    assert len(case.state['postings']) == 1
    assert case.contract.Movement.model_validate_json(case.state['operations'][release.operation_id]['request']) == release


@pytest.mark.asyncio
@pytest.mark.parametrize('signed', [False, True])
async def test_release_of_watch_received_by_authorized_delegate(ledger, signed):
    case = ledger
    case.state.update(custody_recipient=str(uuid4()), signed_delegate=signed)
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    if not signed:
        with pytest.raises(PublicError, match='actual_buyer_receipt_required'):
            await reserve(case, release)
        assert not case.state['postings']
        return

    await reserve(case, release)
    confirmed, _ = await deliver(case, release)
    assert confirmed['state'] == 'confirmed'
    origin, = case.state['origins']
    assert origin[:2] == (release.operation_id, confirmed['revision'])
    assert origin[2] in case.state['callbacks']
    assert len(case.state['postings']) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('invalid', ['before_payment', 'stale_policy'])
async def test_release_reservation_rejects_invalid_receipt(ledger, invalid):
    case = ledger
    if invalid == 'before_payment':
        case.state['payment_posted_at'] = case.now
    else:
        case.state['receipt_policy'] = 6
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    with pytest.raises(PublicError, match='actual_buyer_receipt_required'):
        await reserve(case, release)
    assert not case.state['operations']

@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['refund', 'release'])
async def test_money_permission_expiring_during_reads_prevents_reservation(ledger, kind):
    case = ledger
    request = case.request
    if kind == 'release':
        request = request.model_copy(update={
            'kind': 'release', 'amount_minor': case.order['total_minor'],
            'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
            'destination': request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
        })
    original_fetchval = case.tx.fetchval
    times = iter((case.now, case.current.valid_until))

    async def fetchval(sql, *args):
        if sql == 'SELECT clock_timestamp()':
            return next(times)
        return await original_fetchval(sql, *args)

    case.tx.fetchval = fetchval
    with pytest.raises(PublicError, match='money_policy_stale'):
        await reserve(case, request)
    assert not case.state['operations'] and not case.state['events']


@pytest.mark.asyncio
@pytest.mark.parametrize('fixed_price', [False, True])
async def test_successful_release_retains_the_exact_signed_posting_event(ledger, fixed_price):
    from bt_contracts.orders.payments.signatures import sign

    case = ledger
    if fixed_price:
        case.state['snapshot']['policy'] = {'revision': case.state['snapshot'].pop('policy_revision')}
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    result, raw = await deliver(case, release)
    assert result['state'] == 'confirmed'
    origin, = case.state['origins']
    proof = case.state['confirmations'][origin[2]]
    assert (proof['operation_id'], proof['payload'], proof['signature']) == (release.operation_id, raw, sign(raw))
    assert await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader) == result
    assert (await deliver(case, release, sequence=1, outcome='declined'))[0] == result
    decline, decline_raw = await deliver(case, release, sequence=2, outcome='declined')
    assert decline == result | {'pending_reason': 'reconciliation_required'}
    assert await case.kernel.settle(case.tx, decline_raw, sign(decline_raw), reader=case.reader) == decline
    assert await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader) == decline
    assert len(case.state['reconciliations']) == 1
    assert case.state['declines'][0][1:] == (release.operation_id, 2, decline_raw, sign(decline_raw))
    assert case.state['origins'] == [origin]
    assert case.state['confirmations'][origin[2]] == proof
    assert len(case.state['postings']) == len(case.state['confirmations']) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('recovery', [False, True])
async def test_release_policy_expiring_during_guard_prevents_posting(ledger, recovery):
    from bt_contracts.orders.payments.signatures import sign

    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    if recovery:
        case.current.hold = True
        await deliver(case, release)
        case.current.hold = False

    async def guard(tx, original):
        assert original == release
        case.state['database_now'] = case.current.valid_until
        return False

    callback = case.contract.MovementCallback(event_id=uuid4(), request=release, outcome='confirmed', sequence=1)
    raw = callback.model_dump_json().encode()
    if recovery:
        with pytest.raises(PublicError, match='money_policy_unavailable') as error:
            await case.kernel.reconcile_movement(
                case.tx, release, case.reader, producer='trust', release_guard=guard, request_id='test-expired',
            )
        assert error.value.status == 503
        assert callback.event_id not in case.state['callbacks']
    else:
        result = await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader, release_guard=guard)
        assert result['pending_reason'] == 'reconciliation_required'
        assert case.state['confirmations'][callback.event_id]['payload'] == raw
    assert case.state['operations'][release.operation_id]['state'] == 'pending'
    assert not case.state['postings'] and not case.state['resolved']


@pytest.mark.asyncio
@pytest.mark.parametrize('reviewed', [False, True, 'current_hold'])
async def test_conclusive_release_decline_frees_reservation(ledger, reviewed):
    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    if reviewed is True:
        review_id = uuid4()
        case.state['reconciliations'].append((review_id, release.operation_id, release.order_id,
                                              case.current.responsible_actor_id))
        case.state['release_checks'].add(review_id)
    case.current.hold = reviewed == 'current_hold'
    outcome, raw = await deliver(case, release, outcome='declined')
    if reviewed:
        assert outcome['state'] == 'pending'
        assert outcome['pending_reason'] == 'reconciliation_required'
        assert len(case.state['release_checks']) == 1
        if case.current.hold:
            held = await case.kernel.reconcile_movement(
                case.tx, release, case.reader, producer='trust', release_guard=None, request_id='test-held',
            )
            assert held['state'] == 'pending'
            case.current.hold = False
        outcome = await case.kernel.reconcile_movement(
            case.tx, release, case.reader, producer='trust', release_guard=None, request_id='test-decline',
        )
    assert outcome['state'] == 'declined' and outcome['pending_reason'] is None
    assert not case.state['postings']
    from bt_contracts.orders.payments.signatures import sign
    replay = await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader)
    assert replay['state'] == ('pending' if reviewed else 'declined')
    replacement = release.model_copy(update={'operation_id': uuid4()})
    assert (await reserve(case, replacement))['state'] == 'pending'


@pytest.mark.asyncio
async def test_legacy_release_recovery_binds_actual_handoff_without_rewriting_request(ledger):
    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    original = case.state['operations'][release.operation_id]['request']
    case.state['non_custody_source'] = True
    case.current.hold = True
    pending, raw = await deliver(case, release)
    assert pending['state'] == 'pending'

    async def recover():
        return await case.kernel.reconcile_movement(
            case.tx, release, case.reader, producer='trust', release_guard=None, request_id='test-legacy',
        )

    case.current.hold = False
    assert (await recover())['state'] == 'pending'
    case.state['legacy_origin'] = True
    assert (await recover())['state'] == 'confirmed'
    assert (await recover())['state'] == 'confirmed'
    assert case.state['legacy_binding'] == (release.operation_id, str(case.request.source_id))
    assert case.state['operations'][release.operation_id]['request'] == original
    assert len(case.state['postings']) == 1
    assert next(iter(case.state['confirmations'].values()))['payload'] == raw


@pytest.mark.asyncio
@pytest.mark.parametrize('acknowledged', [False, True])
async def test_release_decline_preserves_acknowledged_hold(ledger, acknowledged):
    from bt_contracts.orders.payments.signatures import sign

    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    if acknowledged:
        case.state['dispute_held'] = True
        with pytest.raises(PublicError, match='release_prerequisites_required'):
            await reserve(case, release)
        assert not case.state['operations']
        case.state['dispute_held'] = False

    await reserve(case, release)
    case.state['dispute_held'] = acknowledged
    source_blocked = True

    async def guard(tx, original, *, decline):
        assert original == release and decline is True
        return source_blocked

    callback = case.contract.MovementCallback(event_id=uuid4(), request=release, outcome='declined', sequence=1)
    raw = callback.model_dump_json().encode()
    pending = await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader, release_guard=guard)
    assert pending['state'] == 'pending' and pending['pending_reason'] == 'reconciliation_required'
    assert len(case.state['release_checks']) == len(case.state['declines']) == 1

    async def recover():
        return await case.kernel.reconcile_movement(
            case.tx, release, case.reader, producer='trust', release_guard=guard, request_id='test-decline',
        )

    assert await recover() == pending
    source_blocked = False
    result = await recover()
    assert case.state['dispute_held'] == acknowledged
    assert result['state'] == 'declined' and result['pending_reason'] is None
    assert len(case.state['resolved']) == 1
    assert not case.state['postings']


@pytest.mark.asyncio
@pytest.mark.parametrize('field', ['order_id', 'actor_id', 'organization_id'])
async def test_foreign_movement_key_cannot_replay_or_overwrite_original(ledger, field):
    case = ledger
    case.request.amount_minor = 100000
    original = await reserve(case)
    stored = case.state['operations'][case.request.operation_id]
    before = dict(stored)
    # Model an original operation owned by a different record or caller.
    binding = json.loads(stored['request'])
    binding[field] = str(uuid4())
    stored['request'] = json.dumps(binding)
    if field == 'order_id':
        stored['order_id'] = case.contract.Movement.model_validate(binding).order_id
    foreign = dict(stored)

    for call in (
        lambda: case.kernel.lookup(case.tx, case.request, case.reader, producer='trust'),
        lambda: reserve(case),
        lambda: case.kernel.reserve(case.tx, case.request, case.reader, producer='trust', require_new=True),
    ):
        with pytest.raises(PublicError, match='money_operation_unknown') as refused:
            await call()
        assert refused.value.status == 404
        assert stored == foreign
        assert len(case.state['events']) == 1

    stored.update(before)
    assert await reserve(case) == original


@pytest.mark.asyncio
@pytest.mark.parametrize('legacy', [False, True])
async def test_release_recovers_original_confirmation_after_refund_delivery_review_clears(ledger, legacy):
    from bt_contracts.orders.payments.signatures import sign

    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    unrelated = uuid4()
    case.state['reconciliations'].append(
        (unrelated, uuid4(), release.order_id, case.current.responsible_actor_id)
    )
    pending, raw = await deliver(case, release)
    assert pending['state'] == 'pending'
    confirmation_id, = case.state['confirmations']
    assert case.state['release_checks'] == {confirmation_id}
    if legacy:
        case.state['release_checks'].remove(confirmation_id)
        case.state['reconciliations'].pop()

    async def recover():
        return await case.kernel.reconcile_movement(
            case.tx, release, case.reader, producer='trust',
            release_guard=None, request_id='test-release-after-refund-review',
        )

    assert (await recover())['state'] == 'pending'
    assert not case.state['postings']
    case.state['resolved'].add(unrelated)
    case.current.hold = True
    assert (await recover())['state'] == 'pending'
    assert not case.state['postings']
    case.current.hold = False
    confirmed = await recover()
    assert confirmed['state'] == 'confirmed' and confirmed['operation_id'] == str(release.operation_id)
    assert await recover() == confirmed
    assert len(case.state['postings']) == 1
    assert sum(entry[2] for entry in case.state['entries']) == 0
    assert case.state['origins'] == [(release.operation_id, confirmed['revision'], confirmation_id)]
    assert (await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader))['state'] == 'pending'


@pytest.mark.asyncio
@pytest.mark.parametrize('outcome', ['confirmed', 'declined'])
async def test_callback_after_review_requires_terminal_outcome_newer_than_retained_pending(ledger, outcome):
    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    unrelated = uuid4()
    case.state['reconciliations'].append(
        (unrelated, uuid4(), release.order_id, case.current.responsible_actor_id)
    )
    pending, _ = await deliver(case, release, outcome='pending', sequence=2)
    assert pending['state'] == 'pending'
    assert case.state['operations'][release.operation_id]['sequence'] == 0
    case.state['resolved'].add(unrelated)

    for sequence in (1, 2):
        result, _ = await deliver(case, release, sequence=sequence, outcome=outcome)
        assert result['state'] == 'pending'
        assert case.state['operations'][release.operation_id]['sequence'] == 0
        assert not case.state['postings']
    confirmed, _ = await deliver(case, release, sequence=3)
    assert confirmed['state'] == 'confirmed'
    assert len(case.state['postings']) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('allowed', [False, True, None])
async def test_direct_route_checks_release_authority_before_reserving(ledger, monkeypatch, allowed):
    from contextlib import asynccontextmanager
    from unittest.mock import AsyncMock

    from bt_runtime.modules import Module

    case = ledger
    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/journal'
    endpoint = Module(id='L13.journal', root=root, routes=(), migrations=(), authorization=None,
                      fixtures={}, hooks={}, workers=()).load('routes.py:reserve_movement')
    money = case.current.money
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
        'release_amounts': case.contract.ReleaseAmounts(
            gross_minor=money.payable_minor, business_fee_minor=money.seller_commission_minor,
            buyer_fee_minor=money.buyer_fee_minor, shipping_minor=money.shipping_minor,
            tax_minor=money.tax_minor, transfer_minor=money.seller_net_minor,
        ),
    })

    @asynccontextmanager
    async def transaction(pool):
        yield case.tx

    async def guard(tx, movement):
        assert tx is case.tx and movement == release
        assert not case.state['operations'] and not case.state['events']
        return allowed

    monkeypatch.setitem(endpoint.__globals__, 'unit_of_work', transaction)
    monkeypatch.setitem(endpoint.__globals__, 'reserve', case.kernel.reserve)
    monkeypatch.setitem(endpoint.__globals__, 'service', lambda *args: 'trust')
    state = SimpleNamespace(pool=None, money_policy_reader=case.reader)
    checked = AsyncMock(side_effect=guard)
    state.release_transfer_binder = AsyncMock()
    if allowed is not None:
        state.release_reservation_guard = checked
    request = SimpleNamespace(app=SimpleNamespace(state=state), state=SimpleNamespace(request_id='test-release'))
    if allowed:
        assert (await endpoint(release, request))['state'] == 'pending'
        assert (await endpoint(release, request))['state'] == 'pending'
        assert len(case.state['operations']) == len(case.state['events']) == 1
    else:
        with pytest.raises(PublicError) as refused:
            await endpoint(release, request)
        assert refused.value.code == ('release_authority_unavailable' if allowed is None else 'release_prerequisites_required')
        assert not case.state['operations'] and not case.state['events']
    assert checked.await_count == int(allowed is not None)
    if allowed:
        state.release_transfer_binder.assert_awaited_once_with(case.tx, release)
    else:
        state.release_transfer_binder.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('retained,fresh', [('confirmed', 'declined'), ('declined', 'confirmed')])
async def test_fresh_release_callback_cannot_override_retained_terminal_outcome(ledger, retained, fresh):
    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)
    case.current.hold = True
    pending, _ = await deliver(case, release, outcome=retained)
    assert pending['state'] == 'pending'
    # Model a legacy review that retained the signed outcome without its own release review.
    case.state['release_checks'].clear()
    case.state['reconciliations'].clear()
    case.current.hold = False

    outcome, raw = await deliver(case, release, outcome=fresh, sequence=2)
    assert outcome['state'] == 'pending'
    assert outcome['pending_reason'] == 'reconciliation_required'
    from bt_contracts.orders.payments.signatures import sign

    assert await case.kernel.settle(case.tx, raw, sign(raw), reader=case.reader) == outcome
    assert await case.kernel.reconcile_movement(
        case.tx, release, case.reader, producer='trust',
        release_guard=None, request_id='test-conflicting-outcomes',
    ) == outcome
    assert case.state['operations'][release.operation_id]['sequence'] == 0
    assert not case.state['postings'] and not case.state['resolved']
    assert len(case.state['confirmations']) == len(case.state['declines']) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('failure', ['unavailable', 'timeout', 'expired'])
async def test_signed_release_decline_survives_authority_failure(ledger, failure):
    from bt_contracts.orders.payments.signatures import sign

    case = ledger
    release = case.request.model_copy(update={
        'kind': 'release', 'amount_minor': case.order['total_minor'],
        'recipient_id': case.order['seller_id'], 'original_payment_attempt_id': None,
        'destination': case.request.destination.model_copy(update={'owner_id': case.order['seller_id']}),
    })
    await reserve(case, release)

    async def failing_guard(tx, movement, *, decline):
        assert movement == release and decline
        if failure == 'timeout':
            raise TimeoutError
        case.state['database_now'] = case.current.valid_until
        return False

    decline = case.contract.MovementCallback(
        event_id=uuid4(), request=release, outcome='declined', sequence=1,
    )
    raw = decline.model_dump_json().encode()
    signature = sign(raw)
    pending = await case.kernel.settle(
        case.tx, raw, signature, reader=None if failure == 'unavailable' else case.reader,
        release_guard=failing_guard,
    )
    assert pending['state'] == 'pending' and pending['pending_reason'] == 'reconciliation_required'
    assert case.state['declines'] == [(decline.event_id, release.operation_id, 1, raw, signature)]
    assert not case.state['postings']

    case.state.pop('database_now', None)
    declined = await case.kernel.reconcile_movement(
        case.tx, release, case.reader, producer='trust',
        release_guard=None, request_id='test-recover-original-decline',
    )
    assert declined['state'] == 'declined' and declined['pending_reason'] is None
    assert (await case.kernel.settle(case.tx, raw, signature, reader=case.reader))['state'] == 'pending'
    assert not case.state['postings']


@pytest.mark.asyncio
async def test_dispute_release_decision_rejects_another_destination_or_receipt(ledger):
    from service_app.dispute_release import permits_transfer

    contract, tx, order, refund, state = ledger.contract, ledger.tx, ledger.order, ledger.request, ledger.state
    destination_id = uuid4()
    amounts = contract.ReleaseAmounts(gross_minor=515000, business_fee_minor=25000, buyer_fee_minor=15000,
                                      shipping_minor=0, tax_minor=0, transfer_minor=475000)
    transfer = contract.Movement.model_validate(refund.model_dump() | {
        'kind': 'release', 'amount_minor': amounts.gross_minor, 'release_amounts': amounts,
        'original_payment_attempt_id': None, 'recipient_id': order['seller_id'],
        'destination': {'id': destination_id, 'owner_id': order['seller_id'], 'organization_id': None,
                        'revision': 1, 'route': 'card', 'reference': 'SIM-RECIPIENT-' + str(destination_id)},
    })
    decision = dict(destination_id=str(destination_id), receipt_source_id=transfer.source_id,
                    receipt_revision=transfer.source_revision, original_transfer_id=None, original_state=None)
    state['dispute_release_decision'] = decision
    assert await permits_transfer(tx, transfer)
    assert not await permits_transfer(tx, transfer.model_copy(update={'source_revision': transfer.source_revision + 1}))
    decision['destination_id'] = str(uuid4())
    assert not await permits_transfer(tx, transfer)

    decision.update(destination_id=str(destination_id), original_transfer_id=transfer.operation_id,
                    original_state='pending')
    replacement = transfer.model_copy(update={'operation_id': uuid4()})
    assert await permits_transfer(tx, transfer)
    assert not await permits_transfer(tx, replacement)

    decision['original_state'] = 'declined'
    assert not await permits_transfer(tx, transfer)
    assert await permits_transfer(tx, replacement)
    assert not await permits_transfer(tx, replacement.model_copy(update={'source_id': uuid4()}))


@pytest.mark.asyncio
@pytest.mark.parametrize('with_receipt', [True, False])
async def test_direct_refund_preserves_original_receipt_separate_from_policy(ledger, with_receipt):
    case = ledger
    receipt_id = str(uuid4())
    buyer, seller = str(case.order['buyer_id']), str(case.order['seller_id'])
    actual = dict(receipt_id=receipt_id, watch_id=str(case.order['watch_id']), revision=4,
                  custodian=buyer, to_actor=buyer, from_actor=seller,
                  last_receipt_at=case.now.isoformat())
    case.state['refund_custody'] = actual if with_receipt else None

    async def submit():
        return await case.kernel.reserve(case.tx, case.request, case.reader, producer='trust',
                                         bind_refund_custody=True)

    assert (await submit())['state'] == 'pending'
    case.state['refund_custody'] = actual | {'revision': 5, 'receipt_id': str(uuid4())}
    assert (await submit())['state'] == 'pending'
    confirmed, _ = await deliver(case)
    assert confirmed['state'] == 'confirmed'
    assert len(case.state['postings']) == 1
    assert case.state.get('refund_receipts', []) == (
        [(case.request.operation_id, receipt_id, 4)] if with_receipt else [(case.request.operation_id, None, None)]
    )
