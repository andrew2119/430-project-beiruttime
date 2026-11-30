"""Reserve a reviewed dispute refund against the original held payment."""

from uuid import NAMESPACE_URL, UUID, uuid5

from bt_contracts.orders.journal.v3 import Movement
from bt_contracts_core.errors import PublicError
from service_app.custody_receipts import journal_source_id
from service_app.movement_sources import current_recipient, policy_producer
from service_app.sale_refund_basis import retain as retain_sale_remedy

from .movements import reserve


async def reserve_refund(tx, order, body, actual, reader, recipient, request_id, *, remedy_source=None):
    if recipient is None:
        raise PublicError('recipient_unavailable', 'Current recipient authority is required.', status=503)
    attempt = await tx.fetchval(
        """SELECT a.id FROM l13_journal_groups g JOIN l13_payment_attempts a ON a.id=g.attempt_id
           WHERE g.order_id=$1 AND a.state='confirmed' AND a.buyer_id=$2""",
        order['id'], order['buyer_id'],
    )
    if attempt is None:
        raise PublicError('refund_original_payment_required', 'Confirmed original payment is required.', status=409)
    destination = await current_recipient(tx, recipient, body, attempt)
    movement = Movement(
        operation_id=uuid5(NAMESPACE_URL, f'orders/dispute-refund/{body.financial_operation_id}'),
        order_id=order['id'], watch_id=order['watch_id'], actor_id=UUID(body.actor_id),
        organization_id=order['organization_id'], expected_revision=order['revision'],
        quote_id=order['quote_id'], quote_revision=body.quote_revision,
        source_id=journal_source_id(order['id'], actual['receipt_id']), source_revision=actual['revision'],
        kind='refund', amount_minor=body.amount_minor, recipient_id=order['buyer_id'],
        destination=destination, original_payment_attempt_id=attempt,
    )
    if order['order_kind'] == 'sale' and remedy_source is not None:
        await retain_sale_remedy(remedy_source, tx, order, movement, body)
    await reserve(tx, movement, reader, request_id=request_id, producer=policy_producer(order), require_new=True)
    await tx.execute(
        """INSERT INTO l13_dispute_refund_decisions
           (operation_id,order_id,hold_operation_id,binding_hash,movement_id,custody_operation_id,custody_revision)
           VALUES($1,$2,$3,$4,$5,$6,$7)""",
        body.financial_operation_id, order['id'], body.hold_operation_id, body.binding_hash,
        movement.operation_id, actual['receipt_id'], actual['revision'],
    )
    return str(movement.operation_id)
