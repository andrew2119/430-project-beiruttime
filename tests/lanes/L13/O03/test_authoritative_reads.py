"""Current operation evidence refuses stale, mismatched or unbalanced records."""

from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
import inspect
import json
from unittest.mock import AsyncMock

import pytest
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import Module


@pytest.fixture
def evidence(modules, monkeypatch):
    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/journal'
    endpoint = Module(id='L13.journal', root=root, routes=(), migrations=(), authorization=None,
                      fixtures={}, hooks={}, workers=()).load('reads.py:evidence')
    source = inspect.getmodule(endpoint)
    refund_endpoint = source.refund_evidence
    order_id, watch_id, operation_id, receipt_id = [uuid4() for _ in range(4)]
    order = dict(id=order_id, watch_id=watch_id, quote_id=uuid4(), revision=4, financial_revision=2, is_demo=False, currency='USD')
    row = dict(id=operation_id, state='confirmed', revision=2, amount_minor=1200, kind='refund',
               refund_binding_id=operation_id, custody_operation_id=str(receipt_id), custody_revision=3,
               request={'source_id': str(uuid4()), 'source_revision': 8})
    possession = dict(receipt_id=str(receipt_id), watch_id=str(watch_id), revision=3, held=False,
                      custodian='test-buyer', from_actor='test-seller', to_actor='test-buyer', last_receipt_at='2026-11-01T00:00:00+00:00')
    revisions = dict(watch_revision=1, quote_id=str(order['quote_id']), quote_revision=2,
                     source_revision=3, policy_revision=4)
    current = possession | revisions | {'operation_id': str(receipt_id)}
    another = dict(possession, receipt_id=str(uuid4()), revision=8, custodian='test-seller',
                   from_actor='test-buyer', to_actor='test-seller')
    another['operation_id'] = another['receipt_id']
    entries = [dict(account='buyer_held', amount_minor=1200), dict(account='simulated_clearing', amount_minor=-1200)]

    origin_gaps = set()
    reviews = set()
    rows = [row]

    async def fetch(sql, *args):
        if 'FROM l24_custody_operations' in sql:
            assert args[0] == str(order_id)
            binding = json.loads(args[1])
            return [
                {'result': record} for record in (possession, another)
                if record['operation_id'] == record['receipt_id']
                and all(record.get(key) == value for key, value in binding.items())
            ]
        if 'FROM l24_custody_origins' in sql:
            assert args[0] == str(order_id)
            return [
                dict(operation_id=key, revision=revision)
                for key, revision in {
                    str(receipt_id): possession['revision'],
                    another['receipt_id']: another['revision'],
                    current['operation_id']: current['revision'],
                }.items() if key in args[1] and key not in origin_gaps
            ]
        if 'FROM l13_movement_origins' in sql:
            assert args[0] == order_id
            return [] if 'money' in origin_gaps else [
                dict(operation_id=movement['id'], operation_revision=movement['revision'])
                for movement in rows if movement['id'] in args[1]
            ]
        if 'FROM l13_money_operations' in sql:
            return [movement for movement in rows if movement['id'] in args[1]]
        if 'FROM l13_journal_postings' in sql:
            return [dict(id=args[0], currency='USD', total_minor=1200)]
        if 'FROM l13_journal_entries' in sql:
            return entries
        raise AssertionError(sql)

    async def fetchval(sql, *args):
        if 'FROM l13_money_reconciliations_active' in sql:
            assert args[0] == order_id
            return bool(reviews.intersection(args[1]))
        if 'FROM l24_custody_records' in sql:
            assert args == (str(order_id),)
            return current
        assert args[0] == str(order_id)
        return next((record for record in (possession, another)
                     if args[1] in (record['receipt_id'], record['revision'])), None)

    async def fetchrow(sql, *args):
        assert 'JOIN l24_refund_bindings' in sql
        assert args[0] == order_id
        return next((movement for movement in rows if movement['id'] == args[1]
                     and movement['kind'] == 'refund' and movement['refund_binding_id']), None)

    tx = SimpleNamespace(fetch=fetch, fetchrow=fetchrow, fetchval=fetchval)

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    async def lock(tx, selected):
        assert selected == order_id
        return order

    def readable(actor, row):
        if actor.actor.subject_id == 'test-stranger':
            raise PublicError('denied', 'Denied.', status=403)

    monkeypatch.setattr(source, 'unit_of_work', transaction)
    monkeypatch.setattr(source, 'lock_order', lock)
    monkeypatch.setattr(source, 'readable', readable)
    scope = SimpleNamespace(order_id=str(order_id), watch_id=str(watch_id),
                            custodian=current['custodian'], **revisions)
    provider = AsyncMock(return_value=scope)
    verifier = AsyncMock(return_value=True)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        pool=None, custody_current_reader=provider, operation_provenance_reader=verifier)))
    return SimpleNamespace(endpoint=endpoint, refund_endpoint=refund_endpoint, request=request, order_id=order_id, operation_id=operation_id,
                           possession=possession, current=current, entries=entries, order=order, row=row, another=another, provider=provider, scope=scope, verifier=verifier, origin_gaps=origin_gaps, rows=rows, reviews=reviews)


@pytest.mark.asyncio
async def test_exact_balanced_operation_coverage(evidence):
    case = evidence
    del case.request.app.state.operation_provenance_reader
    response = await case.endpoint(case.order_id, case.request, [case.operation_id], 6, principal('test-participant'))
    body = json.loads(response.body)
    assert body['connected'] is True
    assert body['synthetic'] is False and body['seeded'] is False and body['simulated'] is True
    assert body['receipts'][0]['operation_id'] == str(case.operation_id)
    assert body['receipts'][0]['principal_minor'] == 1200
    assert body['receipts'][0]['fees_refunded_minor'] == 0
    assert body['journal'][0]['effect_count'] == 1
    assert sum(row['amount_minor'] for row in body['journal'][0]['entries']) == 0
    assert body['receipts'][0]['custody_reference'] == body['custody'][0]['custody_reference']
    assert response.headers['cache-control'] == 'no-store'


@pytest.mark.asyncio
async def test_current_evidence_refuses_a_selected_operation_under_review(evidence):
    case = evidence
    case.row.update(kind='release', refund_binding_id=None, recovered_custody_id=case.possession['receipt_id'])
    args = (case.order_id, case.request, [case.operation_id], 6, principal('test-participant'))
    case.reviews.add(uuid4())
    original = json.loads((await case.endpoint(*args)).body)
    case.reviews.add(case.operation_id)
    with pytest.raises(PublicError, match='money_reconciliation_required') as error:
        await case.endpoint(*args)
    assert error.value.status == 409
    case.reviews.remove(case.operation_id)
    assert json.loads((await case.endpoint(*args)).body) == original


@pytest.mark.asyncio
@pytest.mark.parametrize('collection_matches', [True, False])
async def test_mixed_direct_refund_and_failed_collection_evidence(evidence, collection_matches):
    case = evidence
    collection_id = uuid4()
    case.possession['operation_id'] = case.possession['receipt_id']
    case.row.update(refund_binding_id=None, custody_operation_id=None, custody_revision=None, request={
        'source_id': case.possession['receipt_id'], 'source_revision': case.possession['revision'],
    })
    case.rows.append(dict(id=collection_id, kind='failed_authentication', state='confirmed',
                          revision=2, amount_minor=1200, request={
                              'source_id': str(uuid4()), 'source_revision': case.possession['revision'],
                          }))
    # The collection's source is the inspection. Only the return binds its confirmed operation.
    case.another.update(state='returned', collection_operation_id=str(collection_id),
                        collection_revision=2 if collection_matches else 1)
    case.current.update(case.another)
    case.scope.custodian = case.current['custodian']
    selected = [case.operation_id, collection_id]
    if not collection_matches:
        with pytest.raises(PublicError, match='custody_binding_mismatch'):
            await case.endpoint(case.order_id, case.request, selected, 6, principal('test-participant'))
        return
    response = await case.endpoint(case.order_id, case.request, selected, 6, principal('test-participant'))
    body = json.loads(response.body)
    expected = {
        str(case.operation_id): (case.possession['receipt_id'], case.possession['revision']),
        str(collection_id): (case.another['receipt_id'], case.another['revision']),
    }
    for section in ('receipts', 'journal', 'custody'):
        assert len(body[section]) == len(expected)
        assert {item['operation_id']: (item['custody_reference'], item['receipt_revision'])
                for item in body[section]} == expected


@pytest.mark.asyncio
@pytest.mark.parametrize('failure', ['stale', 'denied', 'custody_revision', 'unbalanced', 'demo', 'duplicate', 'current_custody', 'unbound', 'self_handoff'])
async def test_invalid_current_evidence_is_refused(evidence, failure):
    case = evidence
    if failure == 'self_handoff':
        case.possession['from_actor'] = case.possession['to_actor']
    if failure == 'unbound':
        case.row.update(custody_operation_id=None, custody_revision=None)
    if failure == 'custody_revision':
        case.possession['revision'] += 1
    if failure == 'unbalanced':
        case.entries[0]['amount_minor'] += 1
    if failure == 'current_custody':
        case.current['revision'] -= 1
    if failure == 'demo':
        case.order['is_demo'] = True
    selected = [case.operation_id] * (2 if failure == 'duplicate' else 1)
    with pytest.raises(PublicError):
        await case.endpoint(case.order_id, case.request, selected, 5 if failure == 'stale' else 6,
                            principal('test-stranger') if failure == 'denied' else principal('test-participant'))


@pytest.mark.asyncio
@pytest.mark.parametrize('held', [True, False])
async def test_incident_preserves_original_receipt_and_advances_current_revision(evidence, held):
    case = evidence
    case.current.update(revision=5, held=held, operation_id='test-incident' if held else 'test-resolution')
    with pytest.raises(PublicError, match='stale_custody_revision'):
        await case.endpoint(case.order_id, case.request, [case.operation_id], 6, principal('test-participant'),
                            expected_custody_revision=3)
    response = await case.endpoint(case.order_id, case.request, [case.operation_id], 6, principal('test-participant'),
                                   expected_custody_revision=5)
    body = json.loads(response.body)
    for section in ('receipts', 'journal', 'custody'):
        entry, = body[section]
        assert entry['custody_reference'] == case.possession['receipt_id']
        assert entry['receipt_revision'] == 3
        assert entry['revision'] == 3
    assert body['custody'][0]['current_revision'] == 5
    assert body['custody'][0]['current_custodian'] == case.possession['custodian']


@pytest.mark.asyncio
async def test_later_handoff_preserves_acknowledged_receipt(evidence):
    case = evidence
    original = await case.endpoint(case.order_id, case.request, [case.operation_id], 6, principal('test-participant'))
    case.current.update(case.another)
    case.scope.custodian = case.current['custodian']
    later = await case.endpoint(case.order_id, case.request, [case.operation_id], 6, principal('test-participant'))
    initial, current = json.loads(original.body), json.loads(later.body)
    assert current['receipts'] == initial['receipts']
    assert current['journal'] == initial['journal']
    custody, = current['custody']
    assert custody['custody_reference'] == case.possession['receipt_id']
    assert custody['current_receipt_reference'] == case.another['receipt_id']
    assert custody['current_revision'] == case.another['revision']
    assert custody['custodian'] == case.possession['custodian']
    assert custody['current_custodian'] == case.another['custodian']


def principal(subject_id):
    return SimpleNamespace(actor=SimpleNamespace(subject_id=subject_id, organization_id=None))


@pytest.mark.asyncio
@pytest.mark.parametrize(('source_error', 'status', 'code'), [
    (PermissionError, 403, 'custody_scope_denied'),
    (ConnectionError, 503, 'custody_scope_unavailable'),
    (TimeoutError, 503, 'custody_scope_unavailable'),
])
async def test_journal_access_does_not_grant_current_custody_access(evidence, source_error, status, code):
    case = evidence
    case.provider.side_effect = source_error
    case.request.app.state.custody_record_reader = AsyncMock(
        return_value=SimpleNamespace(matches=lambda record: True),
    )
    with pytest.raises(PublicError, match=code) as failure:
        await case.endpoint(case.order_id, case.request, [case.operation_id], 6, principal('test-participant'))
    assert failure.value.status == status
    case.provider.assert_awaited_once()
    assert case.provider.await_args.args[1].actor_id == 'test-participant'


@pytest.mark.asyncio
async def test_source_refresh_preserves_acknowledged_operation_and_receipt(evidence):
    case = evidence
    case.scope.source_revision += 1
    response = await case.endpoint(case.order_id, case.request, [case.operation_id], 6,
                                   principal('test-participant'), expected_custody_revision=3)
    body = json.loads(response.body)
    assert body['connected'] is True
    for record in (body['receipts'][0], body['journal'][0], body['custody'][0]):
        assert record['operation_id'] == str(case.operation_id)
        assert record['custody_reference'] == case.possession['receipt_id']
        assert record['receipt_revision'] == 3
    assert body['custody'][0]['current_revision'] == 3


@pytest.mark.asyncio
@pytest.mark.parametrize('field', ['watch_revision', 'quote_revision', 'policy_revision'])
async def test_current_custodian_does_not_mask_stale_source_facts(evidence, field):
    case = evidence
    setattr(case.scope, field, getattr(case.scope, field) + 1)
    with pytest.raises(PublicError, match='stale_custody_revision') as failure:
        await case.endpoint(case.order_id, case.request, [case.operation_id], 6,
                            principal('test-participant'), expected_custody_revision=3)
    assert failure.value.status == 409


@pytest.mark.asyncio
@pytest.mark.parametrize('proof', [False, 'true', ConnectionError('source unavailable')])
async def test_non_demo_records_require_independent_provenance(evidence, proof):
    case = evidence
    if isinstance(proof, Exception):
        case.verifier.side_effect = proof
    else:
        case.verifier.return_value = proof
    with pytest.raises(PublicError, match='operation_provenance_unverified') as failure:
        await case.endpoint(case.order_id, case.request, [case.operation_id], 6, principal('test-participant'))
    assert failure.value.status == 503
    selection = case.verifier.await_args.args[1]
    operation, = selection.operations
    assert selection.order_id == case.order_id and selection.order_revision == 6
    assert selection.current_custody_operation_id == case.current['receipt_id']
    assert selection.current_custody_revision == case.current['revision']
    assert operation.operation_id == case.operation_id and operation.operation_revision == 2
    assert operation.custody_operation_id == case.possession['receipt_id']
    assert operation.custody_revision == case.possession['revision']


@pytest.mark.asyncio
@pytest.mark.parametrize('missing', ['money', 'handoff', 'current'])
async def test_rows_without_native_origin_cannot_produce_connected_evidence(evidence, missing):
    case = evidence
    case.current.update(revision=5, operation_id='test-resolution')
    case.origin_gaps.add({
        'money': 'money', 'handoff': case.possession['receipt_id'], 'current': 'test-resolution',
    }[missing])
    with pytest.raises(PublicError, match='operation_provenance_unverified'):
        await case.endpoint(case.order_id, case.request, [case.operation_id], 6, principal('test-participant'))
    case.verifier.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('bound', [True, False])
@pytest.mark.parametrize('later_handoff', [False, True])
async def test_job_fee_evidence_uses_intake(evidence, bound, later_handoff):
    case = evidence
    case.row.update(
        kind='job_fee',
        refund_binding_id=None,
        fee_custody_id=case.possession['receipt_id'] if bound else None,
        fee_custody_revision=case.possession['revision'] if bound else None,
    )
    if later_handoff:
        case.current.update(case.another)
    case.scope.custodian = case.current['custodian']
    args = (case.order_id, case.request, [case.operation_id], 6, principal('test-participant'))
    if not bound:
        with pytest.raises(PublicError, match='custody_binding_mismatch'):
            await case.endpoint(*args)
        return
    body = json.loads((await case.endpoint(*args)).body)
    for section in ('receipts', 'journal', 'custody'):
        item, = body[section]
        assert item['operation_id'] == str(case.operation_id)
        assert item['custody_reference'] == case.possession['receipt_id']
        assert item['receipt_revision'] == case.possession['revision']
    assert body['journal'][0]['effect_count'] == 1
    assert body['custody'][0]['current_receipt_reference'] == case.current['receipt_id']


@pytest.mark.asyncio
async def test_confirmed_pre_handoff_refund_has_independent_evidence(evidence):
    case = evidence
    case.row.update(custody_operation_id=None, custody_revision=None)
    case.provider.side_effect = AssertionError('Refund evidence must not depend on custody access')
    response = await case.refund_endpoint(case.order_id, case.operation_id, case.request, 6, principal('test-participant'))
    body = json.loads(response.body)
    assert response.headers['cache-control'] == 'no-store'
    assert body['operation_id'] == str(case.operation_id)
    assert body['operation_revision'] == 2
    assert body['order_revision'] == 6
    assert body['currency'] == 'USD' and body['state'] == 'confirmed'
    assert body['principal_minor'] == 1200 and body['fees_refunded_minor'] == 0
    assert body['connected'] and body['simulated'] and body['effect_count'] == 1
    assert sum(entry['amount_minor'] for entry in body['entries']) == 0
    assert 'custody_reference' not in body


@pytest.mark.asyncio
@pytest.mark.parametrize(('change', 'revision', 'subject', 'code'), [
    ('', 6, 'test-stranger', 'denied'),
    ('', 5, 'test-participant', 'stale_revision'),
    ('unbound', 6, 'test-participant', 'operation_unknown'),
    ('pending', 6, 'test-participant', 'operation_evidence_pending'),
    ('unbalanced', 6, 'test-participant', 'journal_evidence_invalid'),
    ('other_clearing', 6, 'test-participant', 'journal_evidence_invalid'),
    ('unverified', 6, 'test-participant', 'operation_provenance_unverified'),
])
async def test_refund_evidence_requires_scoped_current_confirmed_principal(
    evidence, change, revision, subject, code,
):
    case = evidence
    if change == 'unbound':
        case.row['refund_binding_id'] = None
    if change == 'pending':
        case.row['state'] = 'pending'
    if change == 'unbalanced':
        case.entries[0]['amount_minor'] += 1
    if change == 'other_clearing':
        case.entries[1]['account'] = 'fee_income'
    if change == 'unverified':
        case.origin_gaps.add('money')
    with pytest.raises(PublicError) as error:
        await case.refund_endpoint(case.order_id, case.operation_id, case.request, revision, principal(subject))
    assert error.value.code == code
