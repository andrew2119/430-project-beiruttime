"""D24 decisions and their exclusive native journal basis."""

from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid5

from bt_contracts.orders.journal.v3 import CurrentAuthority

from .assessment_return import assessment_release_receipt
from .authority_transport import transaction_deadline
from .orders_kernel import decoded, dispute_held
from .recipients import refund_recipient
from .service_work import active_hold


async def requested(tx, order_id):
    return await tx.fetchval('SELECT operation_id FROM l24_d24_requests WHERE order_id=$1', order_id)


async def decision(tx, order_id):
    return decoded(await tx.fetchval('SELECT decision FROM l24_d24_decisions WHERE order_id=$1', order_id))


async def refund_authority(tx, order, movement, money):
    item = await tx.fetchrow('SELECT * FROM l24_d24_decisions WHERE movement_id=$1 AND order_id=$2',
                             movement.operation_id, order['id'])
    if item is None:
        return None
    record = decoded(item['decision'])
    if (record.get('rule') != 'D24' or movement.kind != 'refund'
            or (movement.source_id, movement.source_revision, movement.expected_revision) != (
                item['decision_id'], 1, item['order_revision'])
            or movement.actor_id != order['buyer_id'] or movement.organization_id != order['organization_id']
            or movement.watch_id != order['watch_id'] or movement.quote_id != order['quote_id']
            or movement.recipient_id != order['buyer_id'] or record['fees_refunded_minor'] != 0
            or movement.amount_minor != record['refund_principal_minor'] + record['refund_job_minor']
            or order['state'] != 'paid_held' or await dispute_held(tx, order['id'])
            or (order['order_kind'] != 'sale' and await active_hold(tx, order['id']))
            or await tx.fetchval('SELECT 1 FROM l24_sale_refund_bases WHERE movement_id=$1', movement.operation_id)):
        raise PermissionError('cancellation_basis_changed')
    # The original payment, not a current wallet selection, defines this refund destination.
    actual = await refund_recipient(tx, SimpleNamespace(subject_id=movement.order_id), movement.original_payment_attempt_id)
    if movement.destination != actual:
        raise PermissionError('cancellation_refund_destination_changed')
    responsible = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE', order['id'])
    if responsible is None:
        raise ConnectionError('cancellation_responsibility_unavailable')
    return CurrentAuthority(request=movement,money=money,valid_until=await transaction_deadline(tx),permitted=True,
        responsible_actor_id=responsible,permitted_refund_minor=movement.amount_minor,fee_already_collected=False)


def return_instruction_id(operation_id):
    return uuid5(NAMESPACE_URL, f'orders/cancellation-return/{operation_id}')


async def return_instruction(tx, order_id):
    return await tx.fetchrow('SELECT * FROM l24_d24_return_instructions WHERE order_id=$1', order_id)


async def blocks_release(tx, movement):
    if await requested(tx, movement.order_id) is None:
        return False
    try:
        # An assessment fee is its own obligation and settles only against the
        # exact paid, returned assessment and immutable reserved movement.
        if await assessment_release_receipt(tx,movement) is not None:
            return False
    except PermissionError:
        return True
    value = await decision(tx, movement.order_id)
    return not (value is not None and value['phase'] in ('paid_before_dispatch','verified_return','resolved_incident')
                and movement.release_amounts.transfer_minor == 0)
