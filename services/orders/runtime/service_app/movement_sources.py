"""Build journal commands from current recipient authority and locked Orders records."""

from bt_contracts.orders.journal.v3 import Movement, ReleaseAmounts, SavedSimulatedRecipient
from bt_contracts_core.errors import PublicError
from pydantic import ValidationError


async def refund_movement(tx, order, plan, recipient_reader, policy_reader):
    command = plan.command
    attempt = await tx.fetchval(
        """SELECT a.id FROM l13_journal_groups g JOIN l13_payment_attempts a ON a.id=g.attempt_id
           WHERE g.order_id=$1 AND a.state='confirmed' AND a.buyer_id=$2""",
        command.subject_id, plan.buyer_id,
    )
    if attempt is None:
        raise PublicError('refund_original_payment_required', 'Confirmed original payment is required.', status=409)
    destination = await current_recipient(tx, recipient_reader, command, attempt)
    movement = Movement(
        **movement_binding(command, command.basis_id, command.source_revision, order_revision=order['revision']),
        kind='refund', amount_minor=command.amount_minor, recipient_id=plan.buyer_id,
        destination=destination, original_payment_attempt_id=attempt,
    )
    return movement, policy_reader, policy_producer(order)


async def release_movement(tx, order, command, source, recipient_reader, policy_reader):
    collected = await tx.fetchval(
        """SELECT EXISTS(SELECT 1 FROM l13_money_operations WHERE order_id=$1
           AND kind IN ('failed_authentication','job_fee') AND state='confirmed')""",
        command.subject_id,
    )
    fee = 0 if collected else source.business_fee_minor
    deductions = fee + source.buyer_fee_minor + source.shipping_minor + source.tax_minor
    amounts = ReleaseAmounts(
        gross_minor=source.total_minor, business_fee_minor=fee, buyer_fee_minor=source.buyer_fee_minor,
        shipping_minor=source.shipping_minor, tax_minor=source.tax_minor, transfer_minor=source.total_minor - deductions,
    )
    destination = await current_recipient(tx, recipient_reader, command, source)
    movement = Movement(
        **movement_binding(command, source.receipt.source_id, source.receipt.source_revision,
                           order_revision=order['revision']),
        kind='release', amount_minor=amounts.gross_minor, recipient_id=source.recipient_owner_id,
        destination=destination, release_amounts=amounts,
    )
    return movement, policy_reader, policy_producer(order)


async def current_recipient(tx, reader, command, source):
    try:
        return SavedSimulatedRecipient.model_validate(await reader(tx, command, source))
    except PermissionError:
        raise PublicError('recipient_denied', 'Current recipient access is required.', status=403) from None
    except ValidationError:
        raise PublicError('recipient_unavailable', 'Current recipient authority is unavailable.', status=503) from None


def movement_binding(command, source_id, source_revision, *, order_revision):
    return dict(
        operation_id=command.operation_id, order_id=command.subject_id, watch_id=command.watch_id,
        actor_id=command.actor_id, organization_id=command.organization_id,
        expected_revision=order_revision, quote_id=command.quote_id, quote_revision=command.quote_revision,
        source_id=source_id, source_revision=source_revision,
    )


def policy_producer(order):
    return 'trust' if order['order_kind'] == 'sale' else 'service-operations'
