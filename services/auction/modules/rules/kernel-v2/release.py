"""Finish a seller's no-bid cancel once Orders has freed the watch.

Orders is called outside every transaction. The cancel is confirmed only after the
watch reads back as no longer held by this auction. A legacy fence, or one holding a
committed bid, is never released here: it stays pending for its follow-up owner.
"""
import asyncio
import json
from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid4, uuid5

from bt_contracts.auction.core.kernel_v4 import KernelCommand, KernelReceipt
from bt_runtime.app.db import unit_of_work
from service_app.engine import decoded, public_lot
from .canonical import execute

RELEASE_REASON = 'No-bid auction cancelled by its seller'


class Held(Exception):
    """The auction is not waiting on this release any more; roll back and move on."""


async def free_watch(request, deps, lot):
    """Ask Orders to free a fence this auction holds with no bid; True once it is free."""
    state = await deps.fence_state(request, lot['watch_id'], lot['listing_id'], lot['id'])
    if state['api_version'] != 2:
        return False
    if state['source_matches'] and state['status'] == 'fenced' and not state['auction_committed']:
        key = f"auction-release:{lot['id']}:{state['revision']}"
        await deps.json('orders', 'POST', '/internal/v2/commitments', request,
            headers={**deps.service_headers(request, 'orders'), 'Idempotency-Key': key},
            json={'operation_key': key, 'watch_id': str(lot['watch_id']), 'listing_id': str(lot['listing_id']),
                  'listing_revision': lot['listing_revision'], 'source_id': str(lot['id']),
                  'expected_revision': state['revision'], 'kind': 'auction_release',
                  'reason': RELEASE_REASON})
        state = await deps.fence_state(request, lot['watch_id'], lot['listing_id'], lot['id'])
    return not state['source_matches']


async def confirm(app, lot):
    """Record the cancel and settle the seller's waiting request in one transaction."""
    try:
        async with unit_of_work(app.state.pool) as tx:
            held = await tx.fetchrow("""SELECT receipt FROM l14_kernel_operations WHERE auction_id=$1
                AND receipt->>'mode'='cancellation_pending' AND receipt->>'code'='cancellation_pending'
                ORDER BY created_at DESC,operation_id LIMIT 1""", lot['id'])
            if held is None:
                raise Held()
            cancel = KernelReceipt.model_validate(decoded(held['receipt']))
            command = KernelCommand(
                operation_id=uuid5(NAMESPACE_URL, f"auction-cancel-confirm:{lot['id']}:{lot['revision']}"),
                auction_id=lot['id'], watch_id=lot['watch_id'], actor_id=cancel.actor_id,
                organization_id=cancel.organization_id, expected_revision=lot['revision'],
                policy_revision=cancel.policy_revision, action='confirm_cancellation')

            async def authorize(tx, command, current):
                if current is None or current['mode'] != 'cancellation_pending':
                    raise Held()
                return cancel.next_actor

            receipt = await execute(tx, command, authorize)
            if receipt.code != 'cancelled':
                raise Held()
            current = await tx.fetchrow('SELECT * FROM auction_lots WHERE id=$1', lot['id'])
            waiting = await tx.fetch("""SELECT id,outcome FROM auction_operations WHERE auction_id=$1
                AND outcome->>'status'='pending' AND outcome->>'code'='cancellation_pending' FOR UPDATE""", lot['id'])
            for row in waiting:
                outcome = {**decoded(row['outcome']), 'status': 'succeeded', 'code': 'cancelled',
                           'auction': public_lot(current, receipt.server_time, version=2)}
                await tx.execute('UPDATE auction_operations SET outcome=$2::jsonb WHERE id=$1',
                                 row['id'], json.dumps(outcome))
    except Held:
        return False
    return True


async def tick(app):
    async with app.state.pool.acquire() as tx:
        lots = await tx.fetch("""SELECT id,watch_id,listing_id,listing_revision,revision FROM auction_lots
            WHERE mode='cancellation_pending' ORDER BY id LIMIT 20""")
    deps = app.state.auction.dependencies
    done = 0
    for lot in lots:
        request = SimpleNamespace(app=app, headers={}, state=SimpleNamespace(request_id=str(uuid4())))
        try:
            if await free_watch(request, deps, lot) and await confirm(app, lot):
                done += 1
        except Exception:
            pass  # Still pending; the next tick retries. No private field is logged.
    return done


async def run(app, stop):
    while not stop.is_set():
        await tick(app)
        try:
            await asyncio.wait_for(stop.wait(), timeout=3)
        except TimeoutError:
            pass
