"""Transactional primitives for the sole Orders journal; no independent balances."""

import asyncio
import hashlib
import json
from datetime import datetime, timedelta

from pydantic import ValidationError

from bt_contracts.orders.journal.v2 import AcceptedMoney, failed_charge_minor
from bt_contracts.orders.journal.v3 import CurrentAuthority, MovementCallback, MovementResult, ReleaseAmounts
from bt_contracts.orders.payments.signatures import verify_payload
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue
from service_app.custody_receipts import (
    accepted_receipt_deadline, buyer_handoff_recipient, journal_source, matches_retained_policy,
    receipt as custody_receipt,
    retained_policy_revision, retained_receipt,
)
from service_app.dispute_release import permits_transfer
from service_app.orders_kernel import decoded, dispute_held, lock_order


def deny(code, status=409):
    raise PublicError(code, 'Reload the current payment record. أعد تحميل سجل الدفع الحالي.', status=status)


async def authority(tx, request, reader, producer):
    if reader is None or producer not in {'trust', 'service-operations'}:
        deny('money_policy_unavailable', 503)
    try:
        async with asyncio.timeout(2):
            current = CurrentAuthority.model_validate(await reader(tx, request, producer))
    except PermissionError:
        deny('money_permission_denied', 403)
    except (TimeoutError, ConnectionError, ValidationError, TypeError):
        deny('money_policy_unavailable', 503)
    now = await tx.fetchval('SELECT clock_timestamp()')
    if current.request != request or not current.permitted:
        deny('money_permission_denied', 403)
    if (current.money.order_kind == 'sale') != (producer == 'trust'):
        deny('money_producer_denied', 403)
    if now >= current.valid_until:
        deny('money_policy_stale')
    return current, now


def result(row):
    return MovementResult(operation_id=row['id'], order_id=row['order_id'], state=row['state'],
                          revision=row['revision'], amount_minor=row['amount_minor'],
                          release_amounts=decoded(row['request']).get('release_amounts'),
                          recognized_fee_minor=row.get('recognized_fee_minor', 0),
                          journal_group_id=row['id'] if row['state'] == 'confirmed' else None,
                          next_actor=row['next_actor'], next_review_at=row['next_review_at']).model_dump(mode='json')


async def original(tx, request, *, scoped=False):
    if scoped:
        row = await tx.fetchrow(
            """SELECT * FROM l13_money_operations
               WHERE id=$1 AND order_id=$2 AND request->>'actor_id'=$3
                 AND (request->>'organization_id') IS NOT DISTINCT FROM $4::text AND kind=$5""",
            request.operation_id, request.order_id, str(request.actor_id),
            str(request.organization_id) if request.organization_id is not None else None, request.kind,
        )
    else:
        row = await tx.fetchrow('SELECT * FROM l13_money_operations WHERE id=$1', request.operation_id)
    if row and decoded(row['request']) != request.model_dump(mode='json'):
        deny('money_operation_conflict')
    return row


async def lookup(tx, request, reader=None, producer=None):
    """Private recovery always rechecks current scope, even for a final receipt."""
    await lock_order(tx, request.order_id)
    await authority(tx, request, reader, producer)
    row = await original(tx, request, scoped=True)
    if row is None:
        deny('money_operation_unknown', 404)
    return await current_result(tx, row)


async def current_result(tx, row):
    value = result(row)
    if await tx.fetchval('SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', row['order_id']):
        value['pending_reason'] = 'reconciliation_required'
    return value


def validate(order, request, current, now):
    money = current.money
    if order['revision'] != request.expected_revision:
        deny('stale_revision')
    if (order['watch_id'] != request.watch_id or order['quote_id'] != request.quote_id
            or order['currency'] != 'USD' or order['total_minor'] != money.payable_minor
            or order.get('order_kind', 'sale') != money.order_kind):
        deny('money_order_binding_mismatch')
    if request.kind in {'refund', 'release'}:
        if order['state'] != 'paid_held':
            deny('payment_required')
        expected = order['buyer_id'] if request.kind == 'refund' else order['organization_id'] or order['seller_id']
        if (request.recipient_id != expected or request.destination.owner_id != expected
                or request.destination.organization_id != (None if request.kind == 'refund' else order['organization_id'])):
            deny('money_recipient_mismatch')
    if request.kind == 'refund':
        if not request.amount_minor <= min(current.permitted_refund_minor, money.refundable_max_minor):
            deny('refund_limit')
    elif request.kind == 'release':
        if request.release_amounts.transfer_minor == 0:
            if not current.charges_ready or current.hold:
                deny('release_prerequisites_required')
        elif (not current.release_ready or current.hold or current.received_at is None
                or current.window_ends_at is None or current.received_at > now or now < current.window_ends_at):
            deny('release_prerequisites_required')
    else:
        method = request.method
        if (method.payer_id != order['seller_id'] or method.organization_id != order['organization_id']
                or request.recipient_id != method.payer_id):
            deny('collection_payer_mismatch')
        if request.kind == 'failed_authentication':
            if not current.private_sale or not current.inspection_failed or money.order_kind != 'sale':
                deny('actual_failed_inspection_required')
            try:
                amount = failed_charge_minor(money)
            except ValueError:
                deny('accepted_return_line_required')
        else:
            if money.order_kind == 'sale':
                deny('job_required')
            amount = money.seller_commission_minor
        if request.amount_minor != amount or current.fee_already_collected:
            deny('collection_amount_or_fee_conflict')


async def buyer_receipt_ready(tx, request, order, current, now, snapshot, *, recover_original=False):
    if request.release_amounts.transfer_minor == 0:
        return True
    if order.get('buyer_returned_at') is not None and order.get('order_kind') == 'service_job':
        from service_app.assessment_return import assessment_release_receipt

        try:
            return await assessment_release_receipt(tx, request) is not None
        except PermissionError:
            return False
    record = decoded(await tx.fetchval(
        'SELECT body FROM l24_custody_records WHERE order_id=$1', str(request.order_id),
    ))
    if not record or record.get('state') != 'received':
        return False
    bound = await journal_source(tx, request.order_id, str(request.source_id), request.source_revision)
    actual = await custody_receipt(tx, request.order_id, request.watch_id, record, require_origin=True)
    if (not actual or actual.get('state') != 'received' or buyer_handoff_recipient(actual, record, order['buyer_id']) is None
            or actual.get('buyer_received_at') != actual.get('last_receipt_at')
            or actual.get('buyer_received_at') != record.get('buyer_received_at')
            or actual.get('watch_revision') != record.get('watch_revision')
            or actual.get('quote_id') != str(request.quote_id)
            or actual.get('quote_revision') != request.quote_revision):
        return False
    policy = await retained_policy_revision(tx, request.order_id, snapshot)
    if not matches_retained_policy(actual, record, policy):
        return False
    deadline = accepted_receipt_deadline(actual, 72 if current.private_sale else 168)
    if deadline is None:
        return False
    received = datetime.fromisoformat(actual['last_receipt_at'])
    posted_at = await tx.fetchval('SELECT posted_at FROM l13_journal_groups WHERE order_id=$1', request.order_id)
    if posted_at is None or not posted_at <= received <= now or now < deadline:
        return False
    if bound is not None:
        return bound['receipt_id'] == actual['receipt_id']
    if not recover_original or current.received_at != received:
        return False
    # Only reservations already pending at migration may acquire a new binding.
    # The original signed movement remains byte-for-byte unchanged.
    return bool(await tx.fetchval(
        '''WITH bound AS (
               INSERT INTO l24_legacy_release_receipts(operation_id,custody_operation_id)
               SELECT r.operation_id,o.operation_id FROM l13_legacy_release_reservations r
               JOIN l24_custody_origins o ON o.operation_id=$2
               WHERE r.operation_id=$1
               ON CONFLICT(operation_id) DO NOTHING RETURNING custody_operation_id
           )
           SELECT EXISTS(SELECT 1 FROM bound UNION ALL
             SELECT 1 FROM l24_legacy_release_receipts WHERE operation_id=$1 AND custody_operation_id=$2)''',
        request.operation_id, actual['receipt_id'],
    ))


async def reserve(tx, request, reader=None, request_id='money-reserve', producer=None, *,
                  before_insert=None, require_new=False, release_guard=None, refund_fee=None,
                  bind_refund_custody=False, bind_release_transfer=None):
    """Caller owns transaction. The policy reader serializes all current source facts."""
    order = await lock_order(tx, request.order_id)
    current, now = await authority(tx, request, reader, producer)
    prior = None if require_new else await original(tx, request, scoped=True)
    if prior:
        value = result(prior)
        if await tx.fetchval('SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', request.order_id):
            value['pending_reason'] = 'reconciliation_required'
        return value
    if await tx.fetchval('SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', request.order_id):
        deny('money_reconciliation_required')
    if request.kind == 'release' and (
        await dispute_held(tx, request.order_id) or not await permits_transfer(tx, request)
    ):
        deny('release_prerequisites_required')
    validate(order, request, current, now)
    retained = await tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1', request.order_id)
    if not retained or retained['quote_revision'] != request.quote_revision:
        deny('retained_quote_required')
    snapshot = decoded(retained['snapshot'])
    money = current.money
    if any(snapshot.get(key) != value for key, value in money.model_dump().items()
           if key not in {'order_kind', 'refundable_max_minor'}):
        deny('retained_money_mismatch')
    fee_key = f'job-fee:{request.order_id}:{request.quote_id}'
    receivable = money.seller_commission_minor if money.order_kind != 'sale' else 0
    if request.kind == 'refund':
        if order.get('order_kind') == 'service_job' and await tx.fetchval(
                'SELECT 1 FROM l24_maintenance_assessments WHERE order_id=$1',request.order_id):
            deny('assessment_fee_nonrefundable')
        if refund_fee is not None and refund_fee != (fee_key, receivable):
            deny('retained_money_mismatch')
        payment = await tx.fetchrow(
            '''SELECT a.id,a.route FROM l13_journal_groups g JOIN l13_payment_attempts a ON a.id=g.attempt_id
            WHERE g.order_id=$1 AND a.state='confirmed' ''', request.order_id)
        if (not payment or payment['id'] != request.original_payment_attempt_id
                or payment['route'] != request.destination.route):
            deny('refund_original_payment_required')
    elif request.kind == 'job_fee':
        retained_fee = await tx.fetchval(
            'SELECT amount_minor FROM l13_job_fee_receivables WHERE collection_key=$1', fee_key,
        )
        if retained_fee is not None and retained_fee != request.amount_minor:
            deny('fee_collection_binding_mismatch')
    rows = await tx.fetch("SELECT * FROM l13_money_operations WHERE order_id=$1 AND state<>'declined'", request.order_id)
    principal = sum(row['amount_minor'] for row in rows if row['kind'] == 'refund')
    recognized = sum(row.get('recognized_fee_minor', 0) for row in rows if row['kind'] == 'refund')
    buyer_fee = money.buyer_fee_minor - recognized
    release = next((row for row in rows if row['kind'] == 'release'), None)
    fee_collection = any(row['kind'] in {'failed_authentication', 'job_fee'} for row in rows)
    if request.kind == 'refund':
        if release or principal + request.amount_minor > min(current.permitted_refund_minor, money.refundable_max_minor):
            deny('refund_limit')
    elif request.kind == 'release':
        if release or any(row['kind'] == 'refund' and row['state'] == 'pending' for row in rows):
            deny('money_reconciliation_required')
        # A collection in flight cannot also be deducted from a payout.
        if any(row['kind'] in {'failed_authentication', 'job_fee'} and row['state'] == 'pending' for row in rows):
            deny('money_reconciliation_required')
        if request.amount_minor != money.payable_minor - principal - recognized:
            deny('release_amount_mismatch')
    elif fee_collection or release:
        deny('fee_already_reserved')
    fee = money.seller_commission_minor
    if request.kind == 'release':
        collected = any(row['kind'] in {'failed_authentication', 'job_fee'} and row['state'] == 'confirmed' for row in rows)
        if current.fee_already_collected != collected:
            deny('fee_collection_binding_mismatch')
        if collected:
            fee = 0
    if request.kind == 'release' and request.amount_minor < fee + buyer_fee + money.shipping_minor + money.tax_minor:
        deny('fee_collection_required')
    if request.kind == 'release':
        if request.release_amounts.transfer_minor == 0 and (principal != money.refundable_max_minor or fee or buyer_fee):
            deny('release_prerequisites_required')
        deductions = fee + buyer_fee + money.shipping_minor + money.tax_minor
        expected = ReleaseAmounts(gross_minor=request.amount_minor, business_fee_minor=fee,
            buyer_fee_minor=buyer_fee, shipping_minor=money.shipping_minor,
            tax_minor=money.tax_minor, transfer_minor=request.amount_minor - deductions)
        if request.release_amounts != expected:
            deny('release_amounts_mismatch')
    if request.kind == 'release' and not await buyer_receipt_ready(tx, request, order, current, now, snapshot):
        deny('actual_buyer_receipt_required')
    if request.kind == 'release' and release_guard is not None:
        try:
            async with asyncio.timeout(2):
                allowed = await release_guard(tx, request)
        except (TimeoutError, ConnectionError):
            deny('release_authority_unavailable', 503)
        if allowed is not True:
            deny('release_prerequisites_required')
    now = await tx.fetchval('SELECT clock_timestamp()')
    if now >= current.valid_until:
        deny('money_policy_stale')
    if before_insert is not None:
        before_insert(now)
    row = await tx.fetchrow(
        '''INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor,next_review_at)
        VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9)
        ON CONFLICT(id) DO NOTHING RETURNING *''',
        request.operation_id, request.order_id, request.kind, request.model_dump_json(), money.model_dump_json(),
        request.amount_minor, fee, current.responsible_actor_id, now + timedelta(hours=24))
    if row is None:
        deny('money_operation_unknown', 404)
    if request.kind == 'release' and bind_release_transfer is not None:
        await bind_release_transfer(tx, request)
        if await tx.fetchval('SELECT clock_timestamp()') >= current.valid_until:
            deny('money_policy_stale')
    if request.kind == 'refund' and bind_refund_custody:
        custody = decoded(await tx.fetchval(
            'SELECT body FROM l24_custody_records WHERE order_id=$1', str(request.order_id),
        ))
        actual = await retained_receipt(tx, request.order_id, request.watch_id, custody, require_origin=True)
        await tx.execute(
            '''INSERT INTO l24_journal_refund_receipts(operation_id,custody_operation_id,custody_revision)
               VALUES($1,$2,$3)''',
            request.operation_id, actual['receipt_id'] if actual else None, actual['revision'] if actual else None,
        )
    if request.kind == 'refund' and receivable:
        # This is a reference to the retained business fee. Settlement continues
        # to post only the principal to the buyer and collects the fee separately.
        await tx.execute(
            """INSERT INTO l13_job_fee_receivables(collection_key,order_id,quote_id,amount_minor)
               VALUES($1,$2,$3,$4) ON CONFLICT(collection_key) DO NOTHING""",
            fee_key, request.order_id, request.quote_id, receivable,
        )
    await tx.execute('UPDATE l08_orders SET financial_revision=financial_revision+1 WHERE id=$1', request.order_id)
    await emit(tx, row, 'requested', request_id)
    return result(row)


def entries(row):
    amount, fee = row['amount_minor'], row['fee_minor']
    if row['kind'] == 'refund':
        recognized = row.get('recognized_fee_minor', 0)
        return [(account, value) for account, value in [('buyer_held', amount + recognized),
                ('simulated_clearing', -amount), ('fee_income', -recognized)] if value]
    if row['kind'] in {'failed_authentication', 'job_fee'}:
        return [(account, value) for account, value in [('simulated_clearing', amount),
                ('fee_income', -fee), ('transport_payable', -(amount - fee))] if value]
    breakdown = ReleaseAmounts.model_validate(decoded(row['request'])['release_amounts'])
    return [(account, value) for account, value in [('buyer_held', amount),
            ('simulated_clearing', -breakdown.transfer_minor),
            ('fee_income', -(breakdown.business_fee_minor + breakdown.buyer_fee_minor)),
            ('transport_payable', -breakdown.shipping_minor), ('tax_payable', -breakdown.tax_minor)] if value]


async def emit(tx, row, state, request_id):
    await enqueue(tx, EventEnvelope(type='orders.money-' + state + '.v3', source='orders',
        subject=str(row['order_id']), request_id=request_id,
        data={'operation_id': str(row['id']), 'order_id': str(row['order_id']), 'kind': row['kind'],
              'state': row['state'], 'revision': row['revision'], 'simulated': True}),
        ['communications-order-timeline'])


async def mark_reconciliation(tx, row, event_id, request_id, *, release_check=False):
    await tx.execute(
        """INSERT INTO l13_money_reconciliations(event_id,operation_id,order_id,next_actor)
        VALUES($1,$2,$3,$4)""", event_id, row['id'], row['order_id'], row['next_actor'])
    await tx.execute('UPDATE l08_orders SET financial_revision=financial_revision+1 WHERE id=$1', row['order_id'])
    if release_check:
        await tx.execute('INSERT INTO l13_release_recovery_checks(event_id) VALUES($1)', event_id)
    await emit(tx, row, 'reconciliation', request_id)


async def release_policy_deadline(tx, request, order, reader, guard, *, recovery_actor=None):
    producer = 'trust' if order.get('order_kind', 'sale') == 'sale' else 'service-operations'
    try:
        # Only the current permission query uses the authenticated recovery actor.
        policy_request = request
        if recovery_actor is not None and recovery_actor != request.actor_id:
            policy_request = request.model_copy(update={'actor_id': recovery_actor})
        current, now = await authority(tx, policy_request, reader, producer)
        if recovery_actor is not None and current.responsible_actor_id != recovery_actor:
            return None
        # A reservation can advance financial state. Check today's prerequisites
        # against the original transfer without requiring its old order revision.
        validate(dict(order) | {'revision': request.expected_revision}, request, current, now)
    except PublicError as error:
        if error.status == 503 or error.code == 'money_policy_stale':
            deny('money_policy_unavailable', 503)
        return None
    if guard is not None and await guard(tx, request) is True:
        return None
    if request.release_amounts.transfer_minor:
        retained = await tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1', request.order_id)
        if not retained or retained['quote_revision'] != request.quote_revision:
            return None
        if not await buyer_receipt_ready(
            tx, request, order, current, now, decoded(retained['snapshot']), recover_original=True,
        ):
            return None
    return current.valid_until


async def release_decline_deadline(tx, request, order, reader, guard, *, recovery_actor=None, responsible_actor=None):
    producer = 'trust' if order.get('order_kind', 'sale') == 'sale' else 'service-operations'
    actor = recovery_actor or request.actor_id
    policy_request = request.model_copy(update={'actor_id': actor}) if actor != request.actor_id else request
    try:
        current, _ = await authority(tx, policy_request, reader, producer)
    except PublicError as error:
        if error.status == 503 or error.code == 'money_policy_stale':
            deny('money_policy_unavailable', 503)
        return None
    responsible = responsible_actor or recovery_actor
    if responsible is not None and current.responsible_actor_id != responsible:
        return None
    if current.hold and not await dispute_held(tx, request.order_id):
        return None
    if guard is not None and await guard(tx, request, decline=True) is True:
        return None
    return current.valid_until


async def release_outcome_conflicts(tx, row, outcome):
    """Check retained opposite outcomes under the order lock."""
    opposite_table = (
        'l13_release_recovery_confirmations' if outcome == 'declined' else 'l13_release_recovery_declines'
    )
    return await tx.fetchval(
        f"""SELECT EXISTS(
               SELECT 1 FROM {opposite_table} opposite
               WHERE opposite.operation_id=$1 AND opposite.sequence>=$2
                 AND NOT EXISTS (
                     SELECT 1 FROM l13_release_recovery_pending p
                     WHERE p.operation_id=opposite.operation_id AND p.sequence>opposite.sequence
                 )
           )""", row['id'], row['sequence'],
    )


async def unrelated_refund_reconciliation(tx, movement):
    return await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l13_money_reconciliations_active r
        WHERE r.order_id=$1 AND NOT EXISTS (SELECT 1 FROM l24_refund_delivery d
            WHERE d.operation_id=$2 AND r.operation_id=$2 AND d.review_event_id=r.event_id))''',
        movement.order_id, movement.operation_id)


async def settle(tx, raw, signature, request_id='money-result', *, reader=None, release_guard=None, recovery_actor=None):
    """Verify exact signed bytes before any lookup; no caller-supplied policy result."""
    callback = verify_payload(raw, signature, MovementCallback)
    request = callback.request
    # Global callback serialization precedes aggregate locking, as in checkout.
    await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'l13-money-event:' + str(callback.event_id))
    order = await lock_order(tx, request.order_id)
    row = await original(tx, request)
    if row is None:
        deny('money_operation_unknown', 404)
    digest = hashlib.sha256(callback.model_dump_json().encode()).hexdigest()
    prior = await tx.fetchrow('SELECT * FROM l13_money_callbacks WHERE event_id=$1', callback.event_id)
    if prior:
        if prior['digest'] != digest:
            deny('money_callback_conflict')
        value = decoded(prior['result'])
        if await tx.fetchval('SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', request.order_id):
            value['pending_reason'] = 'reconciliation_required'
        return value
    conflicting = row['state'] == 'declined' and (
        callback.outcome == 'confirmed'
        or (callback.outcome == 'pending' and callback.sequence > row['sequence']))
    release_decline_conflict = (
        request.kind == 'release' and row['state'] == 'confirmed'
        and callback.outcome == 'declined' and callback.sequence > row['sequence']
    )
    conflicting = conflicting or release_decline_conflict
    review = bool(await tx.fetchval(
        'SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', request.order_id))
    advances = row['state'] not in {'confirmed', 'declined'} and callback.sequence > row['sequence']
    if advances and request.kind == 'release' and callback.outcome in {'confirmed', 'declined'}:
        advances = not await tx.fetchval(
            '''SELECT EXISTS(SELECT 1 FROM l13_release_recovery_pending
                             WHERE operation_id=$1 AND sequence >= $2)''',
            row['id'], callback.sequence,
        )
    release_advances = advances and request.kind == 'release'
    release_confirmation = release_advances and callback.outcome == 'confirmed'
    blocked = release_advances and (
        review or (callback.outcome != 'declined' and await dispute_held(tx, request.order_id))
        or not await permits_transfer(tx, request)
    )
    policy_deadline = None
    if release_advances and callback.outcome in {'confirmed', 'declined'} and not blocked:
        blocked = await release_outcome_conflicts(tx, row, callback.outcome)
    if release_advances and callback.outcome in {'confirmed', 'declined'} and not blocked:
        # A failed authority check rolls back settlement and leaves the verified
        # outcome available for retention by the enclosing transaction.
        try:
            async with tx.transaction(), asyncio.timeout(2):
                if release_confirmation:
                    policy_deadline = await release_policy_deadline(
                        tx, request, order, reader, release_guard, recovery_actor=recovery_actor,
                    )
                else:
                    policy_deadline = await release_decline_deadline(
                        tx, request, order, reader, release_guard, recovery_actor=recovery_actor,
                    )
                blocked = policy_deadline is None
                if not blocked:
                    row = await advance(tx, row, callback, request_id, policy_deadline=policy_deadline)
        except (TimeoutError, ConnectionError):
            blocked = True
        except PublicError as error:
            if error.code != 'money_policy_unavailable':
                raise
            blocked = True
    elif advances and not blocked:
        remedy_deadline = None
        if request.kind == 'refund' and callback.outcome == 'confirmed':
            basis = await tx.fetchval('''SELECT CASE
                WHEN EXISTS(SELECT 1 FROM l24_sale_refund_bases WHERE movement_id=$1 AND order_id=$2) THEN 'dispute'
                WHEN EXISTS(SELECT 1 FROM l24_d24_decisions WHERE movement_id=$1 AND order_id=$2) THEN 'cancellation' END''',
                request.operation_id, request.order_id)
            if basis is not None:
                if (recovery_actor not in (None, request.actor_id)
                        or review and await unrelated_refund_reconciliation(tx, request)):
                    deny('money_policy_unavailable', 503)
                if basis == 'dispute' and await tx.fetchval('''SELECT EXISTS (
                    SELECT 1 FROM l13_dispute_hold_receipts h WHERE h.order_id=$1 AND h.resolves_operation_id IS NULL
                    AND NOT EXISTS(SELECT 1 FROM l13_dispute_hold_receipts r WHERE r.resolves_operation_id=h.operation_id)
                    AND NOT EXISTS(SELECT 1 FROM l13_dispute_refund_decisions d WHERE d.movement_id=$2
                      AND d.order_id=h.order_id AND d.hold_operation_id=h.operation_id))''', request.order_id, request.operation_id):
                    deny('money_policy_unavailable', 503)
                producer = 'trust' if order['order_kind'] == 'sale' else 'service-operations'
                current, _ = await authority(tx, request, reader, producer)
                if (basis == 'dispute' and current.responsible_actor_id != request.actor_id
                        or current.permitted_refund_minor < request.amount_minor):
                    deny('money_policy_unavailable', 503)
                remedy_deadline = current.valid_until
        row = await advance(tx, row, callback, request_id, policy_deadline=remedy_deadline)
    if conflicting and not await tx.fetchval(
        """SELECT 1 FROM l13_money_reconciliations_active r
           WHERE r.operation_id=$1 AND NOT EXISTS (
             SELECT 1 FROM l13_release_recovery_checks c WHERE c.event_id=r.event_id
           ) LIMIT 1""", row['id'],
    ):
        await mark_reconciliation(tx, row, callback.event_id, request_id)
    elif blocked and callback.outcome in {'confirmed', 'declined'} and not await tx.fetchval(
        """SELECT 1 FROM l13_money_reconciliations_active r
           JOIN l13_release_recovery_checks c ON c.event_id=r.event_id
           WHERE r.operation_id=$1 LIMIT 1""", row['id'],
    ):
        await mark_reconciliation(tx, row, callback.event_id, request_id, release_check=True)
    value = result(row)
    if await tx.fetchval('SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', request.order_id):
        value['pending_reason'] = 'reconciliation_required'
    await tx.execute('INSERT INTO l13_money_callbacks(event_id,operation_id,digest,result) VALUES($1,$2,$3,$4::jsonb)',
                     callback.event_id, row['id'], digest, json.dumps(value))
    if (blocked and callback.outcome == 'declined') or release_decline_conflict:
        # Keep the signed decline for reconciliation with the retained outcomes.
        await tx.execute(
            '''INSERT INTO l13_release_recovery_declines(event_id,operation_id,sequence,payload,signature)
            VALUES($1,$2,$3,$4,$5)''', callback.event_id, row['id'], callback.sequence, raw, signature,
        )
    if blocked and callback.outcome == 'pending':
        await tx.execute(
            '''INSERT INTO l13_release_recovery_pending(event_id,operation_id,sequence)
            VALUES($1,$2,$3)''', callback.event_id, row['id'], callback.sequence,
        )
    if release_confirmation:
        await tx.execute(
            '''INSERT INTO l13_release_recovery_confirmations(event_id,operation_id,sequence,payload,signature)
            VALUES($1,$2,$3,$4,$5)''', callback.event_id, row['id'], callback.sequence, raw, signature,
        )
    return value


async def advance(tx, row, callback, request_id, *, policy_deadline=None):
    request = callback.request
    recognized = 0
    if request.kind == 'refund' and callback.outcome == 'confirmed':
        money = AcceptedMoney.model_validate(decoded(row['money']))
        refunded = await tx.fetchval(
            "SELECT COALESCE(sum(amount_minor),0) FROM l13_money_operations WHERE order_id=$1 AND kind='refund' AND state='confirmed'", request.order_id)
        if refunded + row['amount_minor'] == money.refundable_max_minor:
            recognized = money.buyer_fee_minor
    row = await tx.fetchrow(
        '''UPDATE l13_money_operations SET state=$2,sequence=$3,revision=revision+1,recognized_fee_minor=$4
        WHERE id=$1 AND ($5::timestamptz IS NULL OR clock_timestamp()<$5) RETURNING *''',
        request.operation_id, callback.outcome, callback.sequence, recognized, policy_deadline)
    if row is None:
        deny('money_policy_unavailable', 503)
    if callback.outcome == 'confirmed':
        await tx.execute(
            'INSERT INTO l13_movement_origins(operation_id,operation_revision,confirmation_event_id) VALUES($1,$2,$3)',
            row['id'], row['revision'], callback.event_id,
        )
        await tx.execute(
            '''INSERT INTO l13_journal_postings(id,order_id,movement_id,currency,total_minor)
            VALUES($1,$2,$1,'USD',$3)''', row['id'], row['order_id'], row['amount_minor'])
        await tx.executemany('INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)',
                             [(row['id'], account, amount) for account, amount in entries(row)])
    await tx.execute('UPDATE l08_orders SET financial_revision=financial_revision+1 WHERE id=$1', request.order_id)
    await emit(tx, row, callback.outcome, request_id)
    return row


async def recover_release(tx, movement, order, *, actor_id, reader, release_guard, request_id, recovery_actor=None):
    # Preserve unrelated payment and conflicting-outcome reviews.
    row = await original(tx, movement)
    if (row is None or row['kind'] != 'release' or row['state'] != 'pending'
            or not await permits_transfer(tx, movement)):
        return
    reviews = await tx.fetch(
        '''SELECT r.event_id,r.operation_id,c.event_id IS NOT NULL AS recoverable
           FROM l13_money_reconciliations_active r
           LEFT JOIN l13_release_recovery_checks c ON c.event_id=r.event_id WHERE r.order_id=$1''',
        row['order_id'],
    )
    # Older settlements could retain a signed outcome under an unrelated review
    # without recording a release-specific review. Recover it once other reviews clear.
    if any(not review['recoverable'] or review['operation_id'] != row['id'] for review in reviews):
        return
    decline = None
    if not await release_outcome_conflicts(tx, row, 'declined'):
        decline = await tx.fetchrow(
            """SELECT d.event_id,d.payload,d.signature FROM l13_release_recovery_declines d
               WHERE d.operation_id=$1 AND d.sequence>$2
                 AND NOT EXISTS (
                    SELECT 1 FROM l13_release_recovery_pending p
                    WHERE p.operation_id=d.operation_id AND p.sequence>=d.sequence
                 )
               ORDER BY d.sequence DESC,d.event_id LIMIT 1""",
            row['id'], row['sequence'],
        )
    held = await dispute_held(tx, row['order_id'])
    if held and decline is None:
        return
    proof = decline
    if proof is None and not await release_outcome_conflicts(tx, row, 'confirmed'):
        proof = await tx.fetchrow(
            """SELECT c.event_id,c.payload,c.signature FROM l13_release_recovery_confirmations c
               WHERE c.operation_id=$1 AND c.sequence>$2
                 AND NOT EXISTS (
                    SELECT 1 FROM l13_release_recovery_pending p
                    WHERE p.operation_id=c.operation_id AND p.sequence>=c.sequence
                 )
               ORDER BY c.sequence DESC,c.event_id LIMIT 1""",
            row['id'], row['sequence'],
        )
    if proof is None:
        return
    callback = verify_payload(proof['payload'], proof['signature'], MovementCallback)
    if (callback.request != movement or callback.outcome != ('declined' if decline else 'confirmed')
            or callback.event_id != proof['event_id'] or callback.sequence <= row['sequence']):
        deny('money_callback_conflict')
    if decline:
        policy_deadline = await release_decline_deadline(
            tx, movement, order, reader, release_guard, recovery_actor=recovery_actor, responsible_actor=actor_id,
        )
    else:
        policy_deadline = await release_policy_deadline(
            tx, movement, order, reader, release_guard, recovery_actor=recovery_actor,
        )
    if policy_deadline is None:
        return
    # Preserve the exact revision a reviewed refund could have observed before a held decline.
    previous_revision = order['revision'] + order['financial_revision'] if held else None
    await advance(tx, row, callback, request_id, policy_deadline=policy_deadline)
    await tx.executemany(
        '''INSERT INTO l13_release_recovery_resolutions
           (review_event_id,outcome_event_id,actor_id,held_decline_previous_revision)
           VALUES($1,$2,$3,$4)''',
        [(review['event_id'], callback.event_id, actor_id, previous_revision) for review in reviews],
    )


async def reconcile_movement(tx, request, reader, *, producer, release_guard, request_id):
    """Recover a direct journal release using its original producer and movement."""
    if request.kind != 'release':
        deny('release_required', 422)
    order = await lock_order(tx, request.order_id)
    current, _ = await authority(tx, request, reader, producer)
    row = await original(tx, request, scoped=True)
    if row is None:
        deny('money_operation_unknown', 404)
    await recover_release(tx, request, order, actor_id=current.responsible_actor_id,
                          reader=reader, release_guard=release_guard, request_id=request_id)
    return await current_result(tx, await original(tx, request))


async def failed_return_status(tx, request, reader=None, producer=None):
    """Custody/publication consume this current result, never a cached paid flag."""
    await lock_order(tx, request.order_id)
    current, _ = await authority(tx, request, reader, producer)
    row = await original(tx, request, scoped=True)
    if request.kind != 'failed_authentication' or not current.inspection_failed or not current.private_sale:
        deny('actual_failed_inspection_required')
    review = await tx.fetchval('SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', request.order_id)
    confirmed = row is not None and row['state'] == 'confirmed' and not review
    return {'return_allowed': confirmed and current.custody_instruction_id is not None,
            'publication_restricted': not confirmed, 'buyer_refund_blocked': False,
            'collection_state': row['state'] if row else 'unavailable'}


async def financial_readiness(tx, order_id):
    """Read under the order lock so pending allocations and receipts share one revision."""
    order = await lock_order(tx, order_id)
    if order['currency'] != 'USD':
        deny('legacy_currency_reconciliation_required')
    rows = await tx.fetch("SELECT * FROM l13_money_operations WHERE order_id=$1 AND state<>'declined'", order_id)
    review = bool(await tx.fetchval('SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', order_id))
    outgoing = [row for row in rows if row['kind'] in {'refund', 'release'}]
    reserved = sum(row['amount_minor'] for row in outgoing if row['state'] == 'pending')
    moved = sum(row['amount_minor'] + row.get('recognized_fee_minor', 0)
                for row in outgoing if row['state'] == 'confirmed')
    held = max(0, order['total_minor'] - moved) if order['state'] == 'paid_held' else 0
    ready = order['state'] == 'paid_held' and not outgoing and not review
    return {'schema_version': 3, 'order_id': str(order_id), 'revision': order['revision'] + order.get('financial_revision', 0),
            'state': 'paid_held' if ready else 'pending' if held or reserved or review or order['state'] in {'payment_unknown', 'expired_fenced'} else 'unpaid',
            'held_minor': held, 'reserved_minor': reserved, 'currency': 'USD',
            'movement_status': ('reconciliation' if review else 'release_pending' if any(row['kind'] == 'release' and row['state'] == 'pending' for row in outgoing)
                else 'refund_pending' if any(row['kind'] == 'refund' and row['state'] == 'pending' for row in outgoing)
                else 'released' if any(row['kind'] == 'release' for row in outgoing)
                else 'refunded' if outgoing else 'none'),
            'simulated': True, 'payment_authority': False}


async def current_paid_fact(tx, order_id, *, version=1):
    from service_app.orders_kernel import paid_fact
    readiness = await financial_readiness(tx, order_id)
    if readiness['state'] != 'paid_held':
        rows = await tx.fetch("SELECT * FROM l13_money_operations WHERE order_id=$1 AND state<>'declined'", order_id)
        if any(row['kind'] in {'refund', 'release'} for row in rows) or await tx.fetchval(
                'SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', order_id):
            deny('financial_readiness_upgrade_required')
    return await paid_fact(tx, order_id, version=version)
