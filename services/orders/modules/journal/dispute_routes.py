"""Authenticated acknowledgement of the Trust dispute hold."""

import asyncio
from datetime import datetime, timedelta
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, Request
from pydantic import ValidationError

from bt_contracts.orders.journal.dispute_holds_v1 import DisputeHoldBinding
from bt_contracts.orders.journal.v3 import Movement
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.custody_receipts import (
    accepted_receipt_deadline, buyer_handoff_recipient, journal_source_id, matches_retained_policy,
    operation as custody_operation, retained_policy_revision, retained_receipt,
)
from service_app.orders_dependencies import service
from service_app.dispute_release import confirmed_transfer, matches_receipt_source, matches_transfer
from service_app.orders_kernel import decoded, dispute_held, lock_order
from service_app.request_body import command_body

from .dispute_refunds import reserve_refund
from .movements import mark_reconciliation

router = APIRouter(tags=['dispute-holds-v1'])


async def matching_receipt(tx, order, body, *, pending_transfer):
    current_revision = order['revision'] + order['financial_revision']
    # A timely intent can arrive after the original transfer advanced the money revision.
    revision_matches = body.payment_revision == current_revision or (
        body.kind == 'open' and pending_transfer and body.payment_revision < current_revision
    )
    if not revision_matches and body.kind == 'refund' and body.payment_revision == current_revision - 1:
        # The exact held payout decline may advance the revision after review.
        # All other receipt, scope and refund checks still use current records.
        revision_matches = await tx.fetchval(
            '''SELECT EXISTS(SELECT 1 FROM l13_release_recovery_resolutions r
                             JOIN l13_money_reconciliations m ON m.event_id=r.review_event_id
                             WHERE r.review_event_id=$1 AND r.held_decline_previous_revision=$2
                               AND m.order_id=$3)''',
            uuid5(NAMESPACE_URL, f'orders/dispute-hold/{body.hold_operation_id}'), body.payment_revision, order['id'],
        )
    if order['currency'] != 'USD' or order['state'] != 'paid_held' or not revision_matches:
        return None
    order_id = order['id']
    quote = await tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1', order_id)
    payment = await tx.fetchval('SELECT posted_at FROM l13_journal_groups WHERE order_id=$1', order_id)
    if quote is None or payment is None or payment > body.received_at or quote['quote_revision'] != body.quote_revision:
        return None
    economics = decoded(quote['snapshot'])
    if any(economics.get(key) != amount for key, amount in (
        ('price_minor', body.principal_minor), ('buyer_fee_minor', body.buyer_fee_minor),
        ('seller_commission_minor', body.business_fee_minor),
    )):
        return None
    custody = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(order_id)))
    current_receipt = await retained_receipt(tx, order_id, order['watch_id'], custody, require_origin=True)
    handoff = custody
    actual = current_receipt
    if body.kind == 'refund':
        # This intent binds the buyer handoff. A new refund also requires the
        # current controlled return. Failure exceptions are adjudicated by O08.
        if (current_receipt is None or custody.get('held') or custody.get('state') != 'returned'
                or current_receipt.get('state') != 'returned'
                or current_receipt['to_actor'] != custody.get('custodian')
                or current_receipt.get('quote_id') != body.quote_id
                or current_receipt.get('quote_revision') != body.quote_revision
                or current_receipt.get('policy_revision') != body.policy_revision
                or not current_receipt.get('approved_return_operation_id')
                or type(current_receipt.get('approved_return_revision')) is not int
                or current_receipt['approved_return_revision'] < 1):
            return None
        handoff = await custody_operation(tx, order_id, body.receipt_id, require_origin=True)
        actual = await retained_receipt(tx, order_id, order['watch_id'], handoff, require_origin=True)
        if (actual is None or actual['revision'] >= current_receipt['revision']
                or actual['to_actor'] != current_receipt['from_actor']):
            return None
    minimum = 72 if order['order_kind'] == 'sale' and quote['seller_type'] == 'private' else 168
    accepted_deadline = accepted_receipt_deadline(actual, minimum) if actual else None
    policy = await retained_policy_revision(tx, order_id, economics)
    if (
        buyer_handoff_recipient(actual, handoff, order['buyer_id']) is not None
        and matches_retained_policy(actual, custody, policy) and policy == body.policy_revision
        and actual['receipt_id'] == body.receipt_id
        and actual.get('quote_id') == body.quote_id and actual.get('quote_revision') == body.quote_revision
        and actual.get('buyer_received_at') == actual['last_receipt_at'] == custody.get('buyer_received_at')
        and accepted_deadline is not None
        and datetime.fromisoformat(actual['last_receipt_at']) == body.received_at
        # Trust v1 signs the route minimum. The retained handoff governs the Orders window.
        and body.closing_at in (accepted_deadline, body.received_at + timedelta(hours=minimum))
        and body.received_at <= await tx.fetchval('SELECT clock_timestamp()')
    ):
        return current_receipt
    return None


async def acknowledge(tx, body, source, request_id, *, money_policy=None, refund_recipient=None, remedy_source=None):
    def receipt(state):
        return {'binding_hash': body.binding_hash, 'state': state}

    order = await lock_order(tx, UUID(body.subject_id))
    # Financial IDs are global across hold and decision kinds.
    await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                     'l13-dispute-intent:' + body.financial_operation_id)
    if any((str(order[key]) if order[key] is not None else None) != getattr(body, key) for key in (
        'watch_id', 'buyer_id', 'seller_id', 'organization_id', 'quote_id',
    )):
        return receipt('denied')
    prior = await tx.fetchrow('SELECT order_id,binding_hash FROM l13_dispute_hold_receipts WHERE operation_id=$1',
                              body.financial_operation_id)
    refund = await tx.fetchrow(
        '''SELECT d.*,m.state,r.operation_id IS NOT NULL AS resolved FROM l13_dispute_refund_decisions d
           JOIN l13_money_operations m ON m.id=d.movement_id
           LEFT JOIN l13_dispute_hold_receipts r ON r.operation_id=d.operation_id
               AND r.order_id=d.order_id AND r.resolves_operation_id=d.hold_operation_id
           WHERE d.operation_id=$1''', body.financial_operation_id,
    )
    if refund and body.kind != 'refund':
        return receipt('denied')
    prior = refund or prior
    if prior and (prior['order_id'] != order['id'] or prior['binding_hash'] != body.binding_hash):
        return receipt('denied')
    accepted_decision = prior is not None and body.kind != 'open'
    if source is None:
        return receipt('pending')
    try:
        async with asyncio.timeout(1):
            authorized = await source(tx, body, replay=prior is not None)
    except PermissionError:
        return receipt('pending' if accepted_decision else 'denied')
    except (TimeoutError, ConnectionError):
        return receipt('pending')
    if authorized is not True:
        return receipt('denied') if authorized is False and not accepted_decision else receipt('pending')
    if prior:
        if body.kind == 'open':
            return receipt('confirmed')
        if refund:
            if refund['state'] == 'declined':
                return receipt('denied')
            confirmed = refund['state'] == 'confirmed' and refund['resolved']
            return receipt('confirmed' if confirmed else 'pending') | {
                'refund_operation_id': str(refund['movement_id']),
            }
        payout = await confirmed_transfer(tx, order['id'], body.financial_operation_id)
        return receipt('confirmed' if payout else 'pending') | {
            'hold_state': 'resolved', 'release_operation_id': payout,
        }
    transfer = await tx.fetchrow(
        "SELECT * FROM l13_money_operations WHERE order_id=$1 AND kind='release' AND state<>'declined'",
        order['id'],
    )
    if transfer and transfer['state'] == 'confirmed':
        return receipt('denied')
    actual = await matching_receipt(tx, order, body, pending_transfer=transfer is not None)
    if actual is None:
        return receipt('denied')
    if body.kind == 'open':
        if body.actor_id not in (body.buyer_id, body.seller_id, *body.business_responders):
            return receipt('denied')
    elif (body.actor_id != body.reviewer_id
          or body.actor_id in (body.buyer_id, body.seller_id, *body.business_responders)
          or not await dispute_held(tx, order['id'])
          or not await tx.fetchval(
              'SELECT 1 FROM l13_dispute_hold_receipts WHERE order_id=$1 AND operation_id=$2 AND resolves_operation_id IS NULL',
              order['id'], body.hold_operation_id,
          )):
        return receipt('denied')
    if body.kind != 'open' and await tx.fetchval(
        """SELECT EXISTS(SELECT 1 FROM l13_dispute_refund_decisions d
           JOIN l13_money_operations m ON m.id=d.movement_id
           WHERE d.order_id=$1 AND d.hold_operation_id=$2 AND m.state='pending')""",
        order['id'], body.hold_operation_id,
    ):
        return receipt('pending')
    if body.kind == 'refund':
        # A signed payout already in flight must be reconciled before money can move.
        if transfer is not None:
            return receipt('pending')
        try:
            async with tx.transaction(), asyncio.timeout(2):
                options = {'remedy_source': remedy_source} if remedy_source is not None else {}
                operation_id = await reserve_refund(tx, order, body, actual, money_policy, refund_recipient, request_id, **options)
        except (TimeoutError, ConnectionError):
            return receipt('pending')
        except (PermissionError, ValidationError, ValueError):
            return receipt('denied')
        except PublicError as error:
            return receipt('pending' if error.status == 503 or error.code == 'money_reconciliation_required' else 'denied')
        return receipt('pending') | {'refund_operation_id': operation_id}
    if body.kind == 'release':
        decision = {
            'destination_id': body.recipient_id,
            'receipt_source_id': journal_source_id(order['id'], actual['receipt_id']),
            'receipt_revision': actual['revision'],
            'original_transfer_id': transfer['id'] if transfer else None,
        }
        if transfer:
            movement = Movement.model_validate(decoded(transfer['request']))
            if not matches_transfer(decision, movement):
                return receipt('denied')
            if not matches_receipt_source(decision, movement) and not await tx.fetchval(
                'SELECT 1 FROM l13_legacy_release_reservations WHERE operation_id=$1', movement.operation_id,
            ):
                return receipt('denied')
    inserted = await tx.fetchval(
        """INSERT INTO l13_dispute_hold_receipts(operation_id,order_id,binding_hash,resolves_operation_id)
           VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING operation_id""",
        body.financial_operation_id, order['id'], body.binding_hash, body.hold_operation_id,
    )
    if inserted is None:
        return receipt('denied')
    if body.kind == 'open' and transfer:
        event_id = uuid5(NAMESPACE_URL, f'orders/dispute-hold/{inserted}')
        await mark_reconciliation(tx, transfer, event_id, request_id, release_check=True)
    else:
        await tx.execute('UPDATE l08_orders SET financial_revision=financial_revision+1 WHERE id=$1', order['id'])
    if body.kind == 'release':
        await tx.execute(
            '''INSERT INTO l13_dispute_release_decisions
               (order_id,operation_id,destination_id,receipt_source_id,receipt_revision,original_transfer_id)
               VALUES($1,$2,$3,$4,$5,$6)''',
            order['id'], inserted, decision['destination_id'], decision['receipt_source_id'],
            decision['receipt_revision'], decision['original_transfer_id'],
        )
        return receipt('pending') | {'hold_state': 'resolved', 'release_operation_id': None}
    return receipt('confirmed')


@router.post('/internal/v1/dispute-holds')
async def dispute_hold(request: Request):
    service(request, 'trust')
    raw = await command_body(request, dict)
    try:
        body = DisputeHoldBinding.model_validate(raw)
        UUID(body.subject_id)
        if body.kind == 'refund':
            UUID(body.actor_id)
        if (raw.get('ready') is not True or type(raw.get('amount_minor')) is not int
                or body.binding_hash != body.digest(raw) or body.financial_operation_id != 'dispute_' + body.operation_id
                or (body.kind == 'open') != (body.hold_operation_id is None)):
            raise ValueError('Invalid dispute binding')
    except (ValidationError, ValueError):
        raise PublicError('invalid_dispute_binding', 'The exact dispute intent is required.', status=422) from None
    async with unit_of_work(request.app.state.pool) as tx:
        state = request.app.state
        provider = getattr(state, 'refund_current_provider', None)
        return await acknowledge(
            tx, body, getattr(state, 'dispute_hold_authority', None), request.state.request_id,
            money_policy=getattr(state, 'money_policy_reader', None),
            remedy_source=getattr(state, 'sale_remedy_authority', None),
            refund_recipient=getattr(provider, 'recipient', None),
        )
