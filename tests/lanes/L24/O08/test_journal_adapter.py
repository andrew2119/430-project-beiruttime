"""The refund facade takes principal and reservations from the sole journal."""

from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest

from .test_refunds import command, facts


def locked_order():
    return {'state': 'paid_held', 'order_kind': 'sale', 'revision': 19, 'watch_id': command().watch_id,
            'quote_id': command().quote_id, 'buyer_id': facts().buyer_id}


def retained_quote():
    return {'quote_revision': 1, 'seller_type': 'private',
            'snapshot': {'price_minor': 500000, 'seller_commission_minor': 25000, 'policy_revision': 1}}


@pytest.mark.asyncio
async def test_refund_request_hides_order_existence_from_an_unscoped_caller(monkeypatch):
    from contextlib import asynccontextmanager
    from unittest.mock import AsyncMock

    from refunds import journal
    from refunds.routes import response
    from refunds.service import Refunds
    from .test_refunds import NOW, authority

    selected = command()
    tx = SimpleNamespace(fetchrow=AsyncMock(side_effect=[None, locked_order()]))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(journal, 'unit_of_work', transaction)
    denied = authority().model_copy(update={'can_refund': False})
    provider = SimpleNamespace(authority=AsyncMock(return_value=denied), facts=AsyncMock())
    refunds = Refunds(journal.Journal(None, provider), lambda: NOW)

    missing = await response(refunds.request(selected))
    inaccessible = await response(refunds.request(selected))
    assert missing.status_code == inaccessible.status_code == 403
    assert missing.body == inaccessible.body == b'{"state":"denied"}'
    assert dict(missing.headers) == dict(inaccessible.headers)
    provider.authority.assert_awaited_once_with(tx, selected)
    provider.facts.assert_not_awaited()


@pytest.mark.asyncio
async def test_canonical_principal_and_reservations_override_source_totals(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[4] / 'services/orders/runtime'))
    from refunds import journal

    async def lock(tx, order_id):
        assert order_id == command().subject_id
        return locked_order()

    async def source(tx, selected):
        return facts(confirmed_minor=0, unresolved_minor=0, paid_principal_minor=900000,
                     retained_principal_minor=900000, business_fee_minor=45000)

    async def fetchrow(sql, *args):
        if 'l13_order_quotes' in sql:
            return retained_quote()
        assert 'l13_journal_groups' in sql
        return {'total_minor': 515000}

    async def fetch(sql, *args):
        assert 'l13_money_operations' in sql
        return [{'kind': 'refund', 'state': 'confirmed', 'amount_minor': 100000},
                {'kind': 'refund', 'state': 'pending', 'amount_minor': 50000}]

    monkeypatch.setattr(journal, 'lock_order', lock)
    async def fetchval(sql, *args):
        return None

    tx = SimpleNamespace(fetchrow=fetchrow, fetch=fetch, fetchval=fetchval)
    result = await journal.Transaction(tx, SimpleNamespace(facts=source)).facts(command())
    assert result.paid_principal_minor == result.retained_principal_minor == 500000
    assert result.business_fee_minor == 25000
    assert (result.confirmed_minor, result.unresolved_minor) == (100000, 50000)


@pytest.mark.asyncio
@pytest.mark.parametrize('changes', [{'buyer_id': uuid4()}, {'kind': 'job'}, {'private_sale': False}])
async def test_current_refund_basis_must_match_locked_order(monkeypatch, changes):
    from unittest.mock import AsyncMock

    from refunds import journal
    from refunds.domain import Refused

    monkeypatch.setattr(journal, 'lock_order', AsyncMock(return_value=locked_order()))
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=retained_quote()))
    provider = SimpleNamespace(facts=AsyncMock(return_value=facts(**changes)))
    with pytest.raises(Refused, match='stale'):
        await journal.Transaction(tx, provider).facts(command())


@pytest.mark.asyncio
@pytest.mark.parametrize(('state', 'claimed', 'exception', 'approval_match', 'allowed'), [
    ('received', True, False, 'exact', False),
    ('received', False, False, 'exact', False),
    ('returned', True, False, 'exact', True),
    ('returned_in_transit', True, False, 'exact', True),
    ('returned', True, False, 'operation', False),
    ('returned', True, False, 'revision', False),
    ('returned', True, False, 'missing', False),
    ('returned', True, False, 'missing_origin', False),
    ('received', True, True, 'exact', True),
    ('received_held', True, True, 'exact', True),
    ('received_held', True, False, 'failed_authentication', True),
    ('returned_held', True, False, 'exact', False),
    (None, False, False, 'exact', True),
    (None, True, False, 'exact', False),
])
async def test_refund_requires_the_exact_controlled_return(monkeypatch, state, claimed, exception, approval_match, allowed):
    from unittest.mock import AsyncMock

    from refunds import journal
    from refunds.domain import Refused, plan
    from .test_refunds import NOW, authority

    selected = command()
    approval_id = uuid4()
    approval = {'operation_id': approval_id, 'revision': 2} if approval_match != 'missing' else None
    failed_authentication = approval_match == 'failed_authentication'
    source = facts(basis='failed_authentication' if failed_authentication else 'dispute',
                   failed_inspection=failed_authentication, custody_transferred=False,
                   controlled_return_received=claimed, recorded_failure_exception=exception, return_approval=approval)
    current = None
    if state:
        held = state.endswith('_held')
        state = state.removesuffix('_held')
        in_transit = state == 'returned_in_transit'
        if in_transit:
            state = 'returned'
        recipient = 'test-receiving-operator' if state == 'returned' else 'test-buyer'
        current = dict(state=state, held=False, watch_id=str(selected.watch_id),
                       quote_id=str(selected.quote_id), quote_revision=selected.quote_revision,
                       receipt_id='test-handoff', revision=4, custodian=recipient, to_actor=recipient,
                       from_actor='test-prior-custodian',
                       last_receipt_at=NOW.isoformat(),
                       approved_return_operation_id=str(uuid4() if approval_match == 'operation' else approval_id),
                       approved_return_revision=1 if approval_match == 'revision' else 2)
        if in_transit:
            current.update(dispatched_at=NOW.isoformat(), buyer_received_at=None, dispute_deadline=None)

    async def fetchval(sql, *args):
        if 'JOIN l24_custody_origins' in sql:
            return None if approval_match == 'missing_origin' else current
        return dict(current, held=True, revision=5) if current and held else current

    tx = SimpleNamespace(
        fetchrow=AsyncMock(side_effect=[
            retained_quote(),
            {'total_minor': 515000},
        ]),
        fetch=AsyncMock(return_value=[]),
        fetchval=fetchval,
    )
    monkeypatch.setattr(journal, 'lock_order', AsyncMock(return_value=locked_order()))
    transaction = journal.Transaction(tx, SimpleNamespace(facts=AsyncMock(return_value=source)))
    canonical = await transaction.facts(selected)
    if allowed:
        assert plan(selected, canonical, authority(), NOW).command == selected
    else:
        with pytest.raises(Refused, match='return_required'):
            plan(selected, canonical, authority(), NOW)
    if current and approval_match != 'missing_origin':
        assert transaction.custody['receipt_id'] == 'test-handoff'
        assert transaction.custody['revision'] == 4
    else:
        assert transaction.custody is None
    if current and held:
        assert not canonical.controlled_return_received



@pytest.mark.asyncio
async def test_basis_expiring_after_planning_cannot_reserve_principal(monkeypatch):
    from datetime import timedelta
    from unittest.mock import AsyncMock

    from bt_contracts.orders.journal.v3 import Movement
    from refunds import journal
    from refunds.domain import Refused, plan
    from .test_refunds import NOW, authority
    from service_app.movement_sources import movement_binding

    selected = command()
    expiry = NOW + timedelta(seconds=1)
    source = facts(basis_valid_until=expiry)
    recipient_id = uuid4()
    movement = Movement(
        **movement_binding(selected, selected.basis_id, selected.source_revision, order_revision=locked_order()['revision']),
        kind='refund', amount_minor=selected.amount_minor, recipient_id=source.buyer_id,
        original_payment_attempt_id=uuid4(),
        destination={'id': recipient_id, 'owner_id': source.buyer_id, 'organization_id': None,
                     'revision': 1, 'route': 'card', 'reference': 'SIM-RECIPIENT-' + str(recipient_id)},
    )

    async def reserve(tx, movement, reader, *, producer, before_insert, require_new, refund_fee):
        assert require_new
        assert refund_fee == (f'job-fee:{selected.subject_id}:{selected.quote_id}', 0)
        before_insert(expiry)

    tx = SimpleNamespace(
        fetchrow=AsyncMock(side_effect=[
            retained_quote(),
            {'total_minor': 515000},
        ]),
        fetch=AsyncMock(return_value=[]),
        fetchval=AsyncMock(return_value=None),
        execute=AsyncMock(),
    )
    monkeypatch.setattr(journal, 'reserve_movement', reserve)
    monkeypatch.setattr(journal, 'lock_order', AsyncMock(return_value=locked_order()))
    provider = SimpleNamespace(facts=AsyncMock(return_value=source),
                               movement=AsyncMock(return_value=(movement, None, 'trust')))
    transaction = journal.Transaction(tx, provider)
    canonical = await transaction.facts(selected)
    with pytest.raises(Refused, match='basis_required'):
        await transaction.reserve(plan(selected, canonical, authority(), NOW))
    tx.execute.assert_not_awaited()


@pytest.mark.asyncio
async def test_refund_lookup_scopes_original_command_before_checking_current_authority(monkeypatch):
    from contextlib import asynccontextmanager
    from unittest.mock import AsyncMock

    from refunds import journal
    from refunds.domain import Refused
    from .test_refunds import authority

    original = command()

    async def fetchval(sql, operation_id, actor_id, organization_id):
        assert "command->>'actor_id'=$2" in sql
        assert "(command->>'organization_id') IS NOT DISTINCT FROM $3" in sql
        if (operation_id, actor_id, organization_id) == (
            original.operation_id, str(original.actor_id), str(original.organization_id),
        ):
            return original.model_dump_json()

    tx = SimpleNamespace(fetchval=fetchval)

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(journal, 'unit_of_work', transaction)
    lock = AsyncMock()
    monkeypatch.setattr(journal, 'lock_order', lock)
    prior = AsyncMock(return_value='test-original-operation')
    monkeypatch.setattr(journal.Transaction, 'prior', prior)
    policy = AsyncMock(return_value=authority())
    adapter = journal.Journal(None, SimpleNamespace(authority=policy))

    assert await adapter.lookup(uuid4(), original.actor_id, original.organization_id) is None
    assert await adapter.lookup(original.operation_id, uuid4(), original.organization_id) is None
    assert await adapter.lookup(original.operation_id, original.actor_id, None) is None
    lock.assert_not_awaited()
    policy.assert_not_awaited()
    prior.assert_not_awaited()

    assert await adapter.lookup(original.operation_id, original.actor_id, original.organization_id) == 'test-original-operation'
    policy.assert_awaited_once_with(tx, original)
    prior.assert_awaited_once_with(original)

    policy.return_value = authority().model_copy(update={'can_refund': False})
    with pytest.raises(Refused, match='denied'):
        await adapter.lookup(original.operation_id, original.actor_id, original.organization_id)
    prior.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize('field', ['subject_id', 'actor_id', 'organization_id'])
async def test_refund_retry_compares_payload_only_within_original_scope(field):
    from unittest.mock import AsyncMock

    from refunds import journal
    from refunds.domain import Refused

    original = command()
    submitted = original.model_copy(update={field: uuid4(), 'amount_minor': original.amount_minor - 1})

    async def scoped_row(sql, operation_id, order_id, actor_id, organization_id):
        assert "m.order_id=$2 AND b.command->>'actor_id'=$3" in sql
        assert "(b.command->>'organization_id') IS NOT DISTINCT FROM $4::text" in sql
        if (operation_id, order_id, actor_id, organization_id) == (
            original.operation_id, original.subject_id, str(original.actor_id), str(original.organization_id),
        ):
            return {'command': original.model_dump_json()}

    transaction = journal.Transaction(SimpleNamespace(fetchrow=AsyncMock(side_effect=scoped_row)), None)
    assert await transaction.prior(submitted) is None
    with pytest.raises(Refused, match='conflict'):
        await transaction.prior(original.model_copy(update={'amount_minor': submitted.amount_minor}))
