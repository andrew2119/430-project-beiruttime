"""Bind a reviewed hold resolution to an actual payout in the sole journal."""

from bt_contracts.orders.journal.v3 import Movement
from service_app.cancellation_decisions import blocks_release
from service_app.orders_kernel import decoded


def matches_receipt_source(decision, movement):
    return (movement.source_id, movement.source_revision) == (
        decision['receipt_source_id'], decision['receipt_revision'],
    )


def matches_transfer(decision, movement, *, original_declined=False):
    if (movement.release_amounts.transfer_minor <= 0
            or str(movement.destination.id) != decision['destination_id']):
        return False
    original = decision['original_transfer_id']
    if original is None:
        return matches_receipt_source(decision, movement)
    # Keep the resolved decision immutable while a new reservation rechecks current authority.
    if original_declined:
        return movement.operation_id != original and matches_receipt_source(decision, movement)
    return movement.operation_id == original


async def permits_transfer(tx, movement):
    decision = await tx.fetchrow(
        """SELECT d.*, original.state AS original_state FROM l13_dispute_release_decisions d
           LEFT JOIN l13_money_operations original ON original.id=d.original_transfer_id
           WHERE d.order_id=$1""", movement.order_id,
    )
    return (decision is None or matches_transfer(
        decision, movement, original_declined=decision['original_state'] == 'declined',
    )) and not await blocks_release(tx, movement)


async def confirmed_transfer(tx, order_id, operation_id):
    row = await tx.fetchrow(
        """SELECT d.*,m.id,m.request,original.state AS original_state FROM l13_dispute_release_decisions d
           LEFT JOIN l13_money_operations original ON original.id=d.original_transfer_id
           JOIN l13_money_operations m ON m.order_id=d.order_id
           JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
               AND p.currency='USD' AND p.total_minor=m.amount_minor
           WHERE d.order_id=$1 AND d.operation_id=$2 AND m.kind='release' AND m.state='confirmed'""",
        order_id, operation_id,
    )
    if row and matches_transfer(
        row, Movement.model_validate(decoded(row['request'])), original_declined=row['original_state'] == 'declined',
    ):
        return str(row['id'])
    return None
