"""Seller-only cancel and end-early of an auction with no bids.

No bid placed by anyone is changed or removed here: the kernel refuses both actions
once a bid is accepted or a first bid is committed. A cancel waits for Orders to free
the watch (release.py); ending early moves the fixed end to now, and the close worker
then records no sale.
"""
import os
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, Request
from pydantic import ValidationError
from bt_contracts.auction.core.kernel_v4 import KernelCommand
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract, EventEnvelope
from bt_events import enqueue
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import require_scope
from service_app.engine import AuctionEngine, decoded, fingerprint, key_for, public_lot
from .canonical import execute

router = APIRouter()
# The person who follows up a cancellation still waiting on Orders after 24 hours.
FOLLOW_UP_OPERATOR = 'BT_AUCTION_FOLLOW_UP_OPERATOR_ID'


class SellerException(Contract):
    action: Literal['cancel', 'seller_end']
    reason: str


def follow_up_operator():
    try:
        operator = UUID(os.environ.get(FOLLOW_UP_OPERATOR, ''))
    except ValueError:
        return None
    return None if operator.int == 0 else operator


def conflict():
    return PublicError('idempotency_conflict', 'This key belongs to a different request.', status=409)


@router.post('/v1/auctions/{auction_id}/exceptions')
async def seller_exception(auction_id: UUID, body: SellerException, request: Request):
    engine = request.app.state.auction
    principal = await engine.dependencies.seller(request)
    require_scope(principal, 'identity.listings.publish', principal.actor.organization_id)
    key = key_for(request)
    revision = request.headers.get('if-match', '').strip('"')
    if not revision.isdecimal() or len(revision) > 15 or int(revision) < 1:
        raise PublicError('revision_required', 'Supply the current revision.', status=422)
    # The reason is the seller's own record; it never enters an event or a log line.
    reason = body.reason.strip()
    if not 10 <= len(reason) <= 2000:
        raise PublicError('reason_required', 'Give a reason of 10 to 2,000 characters.', status=422)
    digest = fingerprint('exception:' + revision, auction_id, body)
    async with request.app.state.pool.acquire() as tx:
        prior = await tx.fetchrow('SELECT * FROM auction_operations WHERE subject_id=$1 AND operation_key=$2',
                                  principal.actor.subject_id, key)
        preflight = await tx.fetchrow('SELECT * FROM auction_lots WHERE id=$1', auction_id)
    if prior:
        if prior['request_hash'] != digest or prior['organization_id'] != principal.actor.organization_id:
            raise conflict()
        return decoded(prior['outcome'])
    if not preflight:
        raise PublicError('not_found', 'Auction not found.', status=404)
    engine.owner(preflight, principal)
    if preflight['currency'] != 'USD':
        raise PublicError('legacy_reconciliation', 'Historic currency is restricted to reconciliation.', status=409)
    operator = follow_up_operator()
    if body.action == 'cancel' and operator is None:
        # A pending cancel needs a named follow-up owner; without one nothing is written.
        raise PublicError('follow_up_unavailable', 'Cancelling is unavailable right now. Try again later.', status=503)

    async def authorize(tx, command, lot):
        if lot is None:
            raise PublicError('not_found', 'Auction not found.', status=404)
        AuctionEngine.owner(lot, principal)
        return operator

    command = KernelCommand(
        operation_id=uuid5(NAMESPACE_URL, f'auction-exception:{principal.actor.subject_id}:{key}'),
        auction_id=auction_id, watch_id=preflight['watch_id'], actor_id=principal.actor.subject_id,
        organization_id=principal.actor.organization_id, expected_revision=int(revision),
        policy_revision=1, action=body.action)
    async with unit_of_work(request.app.state.pool) as tx:
        replay = await engine.operation(tx, principal, key, digest)
        if replay:
            return replay
        try:
            receipt = await execute(tx, command, authorize)
        except ValidationError:
            raise PublicError('follow_up_unavailable', 'This auction needs review first. Try again later.',
                              status=503) from None
        except ValueError:
            raise PublicError('stale_revision', 'Reload the current auction.', status=409) from None
        lot = await tx.fetchrow('SELECT * FROM auction_lots WHERE id=$1', auction_id)
        now = receipt.server_time
        outcome = {'operation_id': str(command.operation_id), 'status': receipt.state, 'code': receipt.code,
                   'auction_id': str(auction_id), 'action': body.action, 'reason': reason,
                   'auction': public_lot(lot, now, version=2)}
        if receipt.code == 'seller_ended':
            await enqueue(tx, EventEnvelope(type='auction.timing-updated.v2', source='auction',
                subject=str(auction_id), time=now, request_id=request.state.request_id,
                data={'auction_id': str(auction_id), 'listing_id': str(lot['listing_id']),
                      'revision': lot['revision'], 'end_version': lot['end_version'],
                      'ends_at': lot['ends_at'].isoformat(), 'mode': lot['mode']}), ['auction-timing-v2'])
        return await engine.store(tx, principal, key, digest, outcome, auction_id)
