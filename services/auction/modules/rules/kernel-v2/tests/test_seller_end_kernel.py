"""The canonical kernel's seller end: only a started auction with no bids ends early, and nothing else changes."""
import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

import pytest
from bt_contracts.auction.core.kernel_v4 import KernelCommand, current_state, decide

NOW = datetime(2026, 11, 17, tzinfo=timezone.utc)


def load_canonical():
    spec = importlib.util.spec_from_file_location('seller_end_canonical', Path(__file__).resolve().parents[1] / 'canonical.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


canonical = load_canonical()


def lot(**changes):
    return dict(currency='USD', mode='bidding', revision=1, watch_id=UUID(int=2), accepted_sequence=0,
                first_bid_confirmed=False, scheduled_ends_at=NOW, leader_id=None,
                reserve_minor=None, opening_minor=400000, current_minor=400000, **changes)


def live(**changes):
    value = lot()
    value.update(starts_at=NOW - timedelta(hours=1), scheduled_ends_at=NOW + timedelta(hours=1),
                 ends_at=NOW + timedelta(hours=1), end_version=1, **changes)
    return value


def command(**changes):
    data = dict(operation_id=UUID(int=1), auction_id=UUID(int=3), watch_id=UUID(int=2),
                actor_id=UUID(int=4), organization_id=None, expected_revision=1,
                policy_revision=1, action='seller_end')
    data.update(changes)
    return KernelCommand(**data)


class Transaction:
    """One locked lot and the retained receipt, standing in for the borrowed database transaction."""

    def __init__(self, value):
        self.lot = value
        self.retained = None
        self.calls = []

    async def execute(self, sql, *args):
        self.calls.append((sql, args))
        if sql.startswith('INSERT'):
            self.retained = dict(command=args[2], receipt=args[3])

    async def fetchrow(self, sql, *args):
        self.calls.append((sql, args))
        if 'l14_kernel_operations' in sql:
            return self.retained
        if sql.startswith('UPDATE') and 'ends_at=$2' in sql:
            self.lot.update(ends_at=args[1], scheduled_ends_at=args[1],
                            end_version=self.lot['end_version'] + 1, revision=self.lot['revision'] + 1)
        elif sql.startswith('UPDATE'):
            self.lot.update(mode=args[1], revision=self.lot['revision'] + 1)
        return dict(self.lot)

    async def fetchval(self, sql):
        return NOW

    def updates(self):
        return sum(sql.startswith('UPDATE') for sql, _ in self.calls)


async def allowed(tx, cmd, current):
    assert current['watch_id'] == cmd.watch_id
    return UUID(int=5)


@pytest.mark.parametrize('changes,when,expected', [
    (dict(), NOW, ('bidding', 'succeeded', 'seller_ended')),
    (dict(), NOW - timedelta(hours=1), ('bidding', 'denied', 'seller_end_denied')),
    (dict(), NOW - timedelta(hours=2), ('bidding', 'denied', 'seller_end_denied')),
    (dict(accepted_sequence=1, leader_id=UUID(int=4)), NOW, ('bidding', 'denied', 'bids_present')),
    (dict(first_bid_confirmed=True), NOW, ('bidding', 'denied', 'bids_present')),
    (dict(mode='first_bid_pending'), NOW, ('first_bid_pending', 'denied', 'bids_present')),
    (dict(mode='cancellation_pending'), NOW, ('cancellation_pending', 'denied', 'seller_end_denied')),
    (dict(mode='listing_edit_pending'), NOW, ('listing_edit_pending', 'denied', 'seller_end_denied')),
    (dict(), NOW + timedelta(hours=1), ('bidding', 'denied', 'auction_ended')),
    (dict(mode='cancelled'), NOW, ('cancelled', 'denied', 'auction_final')),
])
def test_seller_end_only_ends_a_started_auction_with_no_bids(changes, when, expected):
    assert decide(live(**changes), 'seller_end', when) == expected


@pytest.mark.asyncio
async def test_seller_end_moves_the_fixed_end_to_now_and_keeps_bidding():
    tx = Transaction(live())
    receipt = await canonical.execute(tx, command(), allowed)
    assert (receipt.state, receipt.code, receipt.mode, receipt.revision) == ('succeeded', 'seller_ended', 'bidding', 2)
    assert receipt.pending_reason is None and receipt.next_actor is None
    assert tx.lot['ends_at'] == tx.lot['scheduled_ends_at'] == NOW
    assert tx.lot['end_version'] == 2 and tx.lot['mode'] == 'bidding'
    assert decide(tx.lot, 'close', NOW) == ('closed_no_sale', 'succeeded', 'no_sale')
    assert await canonical.execute(tx, command(), allowed) == receipt
    assert tx.updates() == 1


@pytest.mark.asyncio
async def test_seller_end_with_a_bid_changes_nothing():
    tx = Transaction(live(accepted_sequence=1, leader_id=UUID(int=4)))
    original = dict(tx.lot)
    receipt = await canonical.execute(tx, command(), allowed)
    assert (receipt.state, receipt.code) == ('denied', 'bids_present')
    assert tx.lot == original
    assert tx.updates() == 0


@pytest.mark.parametrize('currency', ['LBP', None, 'usd'])
@pytest.mark.asyncio
async def test_seller_end_of_a_historic_currency_waits_for_reconciliation_and_changes_nothing(currency):
    tx = Transaction(lot())
    tx.lot.update(currency=currency, current_minor=500000, accepted_sequence=2,
                  leader_id=UUID(int=4), mode='prebid_reserved')
    original = dict(tx.lot)
    receipt = await canonical.execute(tx, command(), allowed)
    assert (receipt.state, receipt.code) == ('pending', 'currency_reconciliation_required')
    assert receipt.next_actor == UUID(int=5)
    assert receipt.next_review_at == NOW + timedelta(hours=24)
    assert tx.lot == original
    assert tx.updates() == 0
    assert await canonical.execute(tx, command(), allowed) == receipt
    assert await canonical.lookup(tx, command(), allowed) == receipt
    assert 'current_minor' not in receipt.model_dump()
    with pytest.raises(ValueError, match='currency reconciliation'):
        current_state(tx.lot, NOW, receipt)
