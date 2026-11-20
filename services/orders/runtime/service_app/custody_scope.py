"""Current read scope for the Orders-owned custody record."""

from uuid import UUID

from bt_contracts_core.errors import AccessDenied
from bt_runtime.principal import require_scope


def require_order_read(actor, row):
    identity = actor.actor
    if identity.organization_id is None and (
        identity.subject_id == row['buyer_id']
        or (row['organization_id'] is None and identity.subject_id == row['seller_id'])
    ):
        return
    if row['organization_id'] is None:
        raise AccessDenied('Order participation required')
    require_scope(actor, 'orders.read', row['organization_id'])


async def command_binding(tx, order_id):
    return await tx.fetchrow(
        """SELECT w.revision AS watch_revision,o.watch_id,o.quote_id,o.buyer_id,o.seller_id,
                  o.organization_id,o.order_kind,q.quote_revision,q.seller_type,q.snapshot,c.body
           FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id
           JOIN l13_order_quotes q ON q.order_id=o.id AND q.quote_id=o.quote_id
           LEFT JOIN l24_custody_records c ON c.order_id=o.id::text
           WHERE o.id=$1""",
        UUID(order_id),
    )
