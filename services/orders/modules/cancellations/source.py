"""Cancellation facts and effects from the locked order. Missing facts stay unavailable or held."""
from datetime import timedelta

from bt_contracts.orders.cancellations.v1 import Command, Facts
from bt_contracts_core.models import EventEnvelope
from bt_contracts_core.errors import PublicError
from bt_events import enqueue
from service_app.orders_kernel import audit, decoded, lock_order, lock_watch

from .policy import decide
from .service import Conflict, Denied, Unavailable

POLICY_REVISION = 1
ATTEMPTS = {'declined', 'pending', 'unknown', 'confirmed'}
# A finished or lapsed hold has nobody left to act and nothing left to time.
CLOSED = {'next_actor': None, 'next_review_at': None, 'hold_started_at': None, 'last_progress_at': None,
          'escalation_at': None, 'review_overdue': False, 'escalated': False}


def payment_state(order, attempts, outgoing, review):
    """Only a conclusive record counts as unpaid or held."""
    if 'release' in outgoing:
        return 'released'
    if review or order['state'] == 'expired_fenced':
        return 'unknown'
    if order['state'] == 'paid_held':
        return 'paid_held'
    return 'unpaid' if all(state == 'declined' for state in attempts) else 'unknown'


async def released_here(tx, order_id):
    """Whether a cancellation is what released this order's watch."""
    return bool(await tx.fetchval(
        "SELECT 1 FROM l13_unpaid_release_receipts WHERE order_id=$1 AND origin='cancellation'", order_id))


def review_times(facts, now):
    """The 24 and 48 hour reviews, counted from the hold or its last progress."""
    if facts.hold_started_at is None:
        return CLOSED
    anchor = facts.last_progress_at or facts.hold_started_at
    review_at, escalation_at = anchor + timedelta(hours=24), anchor + timedelta(hours=48)
    escalated = now >= escalation_at
    return {'hold_started_at': facts.hold_started_at, 'last_progress_at': facts.last_progress_at,
            'next_review_at': review_at, 'escalation_at': escalation_at,
            'review_overdue': now >= review_at, 'escalated': escalated,
            'next_actor': facts.escalation_actor if escalated else facts.responsible_actor}


class OrdersSource:
    async def lock(self, tx, subject_id, watch_id, principal):
        try:
            order = await lock_order(tx, subject_id)
        except PublicError:
            raise Denied() from None
        operator = await tx.fetchval(
            'SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1', subject_id)
        if principal.actor.subject_id not in (order['buyer_id'], operator):
            raise Denied()
        saved = await tx.fetchrow('SELECT * FROM l13_cancellations WHERE order_id=$1', subject_id)
        if order['state'] == 'expired_released' and saved is None:
            raise Conflict()
        retained = await tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1', subject_id)
        # A hold needs the person already assigned to this order, and amounts need the kept quote.
        if operator is None or operator == order['buyer_id'] or retained is None or order['currency'] != 'USD':
            raise Unavailable()
        quote = decoded(retained['snapshot'])
        attempts = [row['state'] if row['state'] in ATTEMPTS else 'unknown' for row in await tx.fetch(
            'SELECT state FROM l13_payment_attempts WHERE order_id=$1 FOR UPDATE', subject_id)]
        moved = await tx.fetch(
            "SELECT kind,state,amount_minor FROM l13_money_operations WHERE order_id=$1 AND state<>'declined'",
            subject_id)
        review = bool(await tx.fetchval(
            'SELECT 1 FROM l13_money_reconciliations WHERE order_id=$1', subject_id))
        received = bool(await tx.fetchval(
            "SELECT 1 FROM l08_audit WHERE resource_id=$1 AND action='pre-release-intake'", subject_id))
        # Once the seller has handed the watch on, only a return can bring it back.
        handover = await tx.fetchval('SELECT state FROM l24_custody WHERE order_id=$1', subject_id)
        refunds = [row for row in moved if row['kind'] == 'refund']
        job = order['order_kind'] != 'sale'
        # A payment recorded after the release must not hide the saved answer about that release.
        released = saved is not None and await released_here(tx, subject_id)
        return Facts(
            subject_id=order['id'], watch_id=order['watch_id'], buyer_id=order['buyer_id'],
            organization_id=None, revision=order['revision'], quote_id=order['quote_id'],
            quote_revision=retained['quote_revision'], policy_revision=POLICY_REVISION,
            kind='job' if job else 'watch',
            payment='unpaid' if released else payment_state(
                order, attempts, {row['kind'] for row in moved}, review),
            attempts=attempts, principal_minor=quote['price_minor'],
            collected_fee_minor=quote['buyer_fee_minor'],
            refundable_labor_minor=0, unused_returnable_parts_minor=0,
            reserved_refund_minor=sum(r['amount_minor'] for r in refunds if r['state'] != 'confirmed'),
            confirmed_refund_minor=sum(r['amount_minor'] for r in refunds if r['state'] == 'confirmed'),
            # Job work is not recorded here, so a job is never treated as unstarted.
            work_started=job, parts_consumed=False,
            dispatched=handover not in (None, 'awaiting_handover', 'returned'),
            custody_transferred=received or handover == 'received', return_state='none', failure_exception_id=None,
            cancellation_state=saved['state'] if saved else 'none',
            responsible_actor=operator, escalation_actor=operator,
            hold_started_at=saved['held_at'] if saved else None, last_progress_at=None,
        )

    async def authorized(self, tx, facts, principal, action):
        person = principal.actor
        if person.organization_id is not None:
            return False
        if action in ('request', 'read') and person.subject_id == facts.buyer_id:
            return 'buyer' in principal.roles
        if person.subject_id != facts.responsible_actor or 'operator' not in principal.roles:
            return False
        # Refundable job work is not recorded here, so a job cancellation cannot be accepted yet.
        return action in ('decline', 'read') or (action == 'accept' and facts.kind == 'watch')

    async def apply(self, tx, facts, result):
        order_id = facts.subject_id
        # An ended reservation takes no further command; earlier ones still replay.
        if await tx.fetchval("SELECT 1 FROM l08_orders WHERE id=$1 AND state='expired_released'", order_id):
            raise Conflict()
        if result.effect == 'release_commitment':
            await self.release(tx, facts, result)
        else:
            await tx.execute('UPDATE l08_orders SET revision=$2 WHERE id=$1', order_id, result.revision)
            await audit(tx, order_id, 'service:orders', 'cancellation-' + result.state,
                        'Customer cancellation recorded', result.revision)
        await tx.execute(
            '''INSERT INTO l13_cancellations(order_id,state,held_at) VALUES($1,$2,$3)
            ON CONFLICT(order_id) DO UPDATE SET state=EXCLUDED.state,
            held_at=COALESCE(l13_cancellations.held_at,EXCLUDED.held_at)''',
            order_id, result.state, result.hold_started_at)

    async def release(self, tx, facts, result):
        watch = await lock_watch(tx, facts.watch_id)
        if watch['source_id'] != facts.subject_id or watch['status'] != 'reserved':
            raise Unavailable()
        await tx.execute("UPDATE l08_orders SET state='expired_released',revision=$2 WHERE id=$1",
                         facts.subject_id, result.revision)
        await tx.execute(
            '''INSERT INTO l13_unpaid_release_receipts
            (order_id,watch_id,order_revision,released_at,attempt_count,origin)
            VALUES($1,$2,$3,clock_timestamp(),$4,'cancellation')''',
            facts.subject_id, facts.watch_id, result.revision, len(facts.attempts))
        await tx.execute(
            """UPDATE l08_watches SET status='available',source_id=NULL,source_kind=NULL,
            revision=revision+1 WHERE id=$1""", facts.watch_id)
        await audit(tx, facts.subject_id, 'service:orders', 'cancellation-release',
                    'Unpaid reservation cancelled by the customer', result.revision)
        await enqueue(tx, EventEnvelope(
            type='orders.commitment-expired.v3', source='orders', subject=str(facts.subject_id),
            request_id=result.operation_id.hex,
            data={'order_id': str(facts.subject_id), 'watch_id': str(facts.watch_id),
                  'listing_id': str(watch['listing_id']), 'revision': result.revision,
                  'watch_revision': watch['revision'] + 1, 'outcome': 'release',
                  'automatic_relist': False, 'automatic_runner_up': False,
                  'next_action': 'none', 'follow_up_hours': None},
        ), ['catalog', 'communications'])

    async def current(self, tx, facts, result, principal):
        """The saved answer, brought up to date with the decision and the 24 and 48 hour reviews."""
        update = {'revision': facts.revision}
        if result.state not in ('pending', 'accepted'):
            return result.model_copy(update=update)
        if await released_here(tx, facts.subject_id):
            return result.model_copy(update=update | CLOSED | {
                'state': 'accepted', 'pending_reason': None, 'effect': 'release_commitment',
                'refundable_minor': 0, 'completed': True})
        if result.state == 'pending' and facts.cancellation_state == 'declined':
            return result.model_copy(update=update | CLOSED | {
                'state': 'declined', 'pending_reason': 'decision_recorded', 'effect': 'none'})
        if (facts.payment == 'paid_held' and facts.cancellation_state == 'accepted'
                and facts.confirmed_refund_minor >= facts.principal_minor):
            # The price was refunded and no money record is under review. The reservation
            # itself is not released here.
            return result.model_copy(update=update | CLOSED | {
                'state': 'accepted', 'pending_reason': 'refund_recorded', 'effect': 'pause_fulfilment',
                'refundable_minor': 0, 'completed': False})
        now = await tx.fetchval('SELECT clock_timestamp()')
        if result.state == 'pending' and facts.cancellation_state == 'accepted':
            # Accepting moves no money, so this is never shown as completed.
            update |= {'state': 'accepted', 'pending_reason': 'refund_review', 'effect': 'pause_fulfilment',
                       'refundable_minor': max(0, facts.principal_minor - facts.reserved_refund_minor
                                               - facts.confirmed_refund_minor)}
        elif result.state == 'pending':
            if await tx.fetchval(
                    "SELECT 1 FROM l08_orders WHERE id=$1 AND state='expired_released'", facts.subject_id):
                # The reservation ended on its own; the request did not cancel it.
                return result.model_copy(update=update | CLOSED | {
                    'state': 'denied', 'pending_reason': 'reservation_ended', 'effect': 'none'})
            # What is being waited for may have changed since the request was saved.
            asked = Command(operation_id=result.operation_id, subject_id=facts.subject_id,
                            watch_id=facts.watch_id, organization_id=facts.organization_id,
                            expected_revision=facts.revision, action='request', reason='Current review')
            fresh = decide(asked, facts.model_copy(update={'cancellation_state': 'none'}),
                           principal.actor.subject_id, now)
            update['pending_reason'] = fresh.pending_reason if fresh.state == 'pending' else 'decision_required'
        return result.model_copy(update=update | review_times(facts, now))
