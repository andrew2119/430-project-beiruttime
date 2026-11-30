"""Resolve the simulated refund destination from the original Orders payment."""

from bt_contracts.orders.journal.v3 import SavedSimulatedRecipient

from .orders_kernel import lock_order


async def refund_recipient(tx, command, attempt):
    order = await lock_order(tx, command.subject_id)
    route = await tx.fetchval(
        """SELECT a.route FROM l13_journal_groups g
           JOIN l13_payment_attempts a ON a.id=g.attempt_id AND a.order_id=g.order_id
           WHERE g.order_id=$1 AND a.id=$2 AND a.buyer_id=$3
             AND a.state='confirmed' AND a.currency='USD'""",
        order['id'], attempt, order['buyer_id'],
    )
    if route is None:
        raise PermissionError('original_refund_destination_unavailable')
    return saved(attempt, order['buyer_id'], None, route)


def saved(identity, owner, organization, route):
    return SavedSimulatedRecipient(
        id=identity, owner_id=owner, organization_id=organization, revision=1,
        route=route, reference='SIM-RECIPIENT-' + str(identity),
    )
