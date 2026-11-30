"""Orders-owned bindings supplied to fenced sources while the order is locked."""

from bt_contracts_core.errors import PublicError

from .custody_receipts import operation, retained_policy_revision
from .orders_kernel import decoded, dispute_held, lock_watch
from .retained_money import retained_money
from .service_work import active_hold


CUSTODY_FIELDS = (
    'receipt_id', 'revision', 'state', 'held', 'incident_revision', 'custodian', 'from_actor', 'to_actor',
    'watch_id', 'watch_revision', 'quote_id', 'quote_revision', 'policy_revision', 'buyer_received_at',
    'last_receipt_at', 'dispute_deadline', 'accepted_window_hours', 'expert_receipt_id', 'expert_custodian',
    'expert_watch_revision', 'expert_assignment_revision', 'job_intake_receipt_id', 'job_id',
    'job_assignee_id', 'job_source_revision', 'return_approval_operation_id', 'return_approval_revision',
)


def project(row, fields):
    return {key: row[key] for key in fields if key in row} if row else None


async def locked_facts(tx, order):
    order_id = order['id']
    watch = await lock_watch(tx, order['watch_id'])
    quote = await tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1', order_id)
    if quote is None or quote['quote_id'] != order['quote_id']:
        raise ConnectionError('retained_quote_unavailable')
    snapshot = decoded(quote['snapshot'])
    try:
        money = retained_money(snapshot, order['order_kind'])
    except (PublicError, ValueError):
        raise ConnectionError('retained_quote_unavailable') from None
    exact = project(order, ('id', 'buyer_id', 'seller_id', 'organization_id', 'watch_id', 'order_kind',
                            'quote_id', 'state', 'currency', 'total_minor', 'revision', 'financial_revision'))
    exact['order_id'] = exact.pop('id')
    exact['order_revision'] = exact.pop('revision')
    exact['seller_kind'] = quote['seller_type']
    exact['watch_revision'] = watch['revision']
    exact['commitment_current'] = watch['source_id'] == order_id and watch['status'] == 'reserved'
    exact['quote_revision'] = quote['quote_revision']
    exact['policy_revision'] = await retained_policy_revision(tx, order_id, snapshot)
    accepted_fees = snapshot.get('accepted_fee_lines') or {}
    exact['return_line_accepted'] = isinstance(accepted_fees, dict) and accepted_fees.get('return_transport') is True
    paid = await tx.fetchrow('''SELECT g.attempt_id,g.posted_at FROM l13_journal_groups g
        JOIN l13_payment_origins o ON o.posting_id=g.id WHERE g.order_id=$1''', order_id)
    exact['payment_operation_id'] = paid['attempt_id'] if paid else None
    exact['payment_posted_at'] = paid['posted_at'] if paid else None
    exact['payment_revision'] = exact['order_revision'] + exact.get('financial_revision', 0)
    movements = await tx.fetch('''SELECT id,kind,state,amount_minor FROM l13_money_operations
                                 WHERE order_id=$1 AND state<>'declined' ''', order_id)
    exact['refunded_minor'] = sum(row['amount_minor'] for row in movements
                                  if row['kind'] == 'refund' and row['state'] == 'confirmed')
    exact['refund_reserved_minor'] = sum(row['amount_minor'] for row in movements
                                         if row['kind'] == 'refund' and row['state'] == 'pending')
    exact['active_release_operation_id'] = next((row['id'] for row in movements if row['kind'] == 'release'), None)
    exact['money_reconciliation'] = await tx.fetchval('SELECT EXISTS(SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1)', order_id)
    exact['paid_held'] = (paid is not None and order['state'] == 'paid_held' and not exact['money_reconciliation']
                          and not any(row['kind'] in {'release', 'refund'} for row in movements))
    custody = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(order_id)))
    exact['custody'] = project(custody, CUSTODY_FIELDS)
    for name in ('receipt_id', 'expert_receipt_id', 'job_intake_receipt_id'):
        original = await operation(tx, order_id, custody.get(name), require_origin=True) if custody else None
        exact['original_' + name.removesuffix('_id')] = project(original, CUSTODY_FIELDS)
    exact['dispute_held'] = await dispute_held(tx, order_id)
    exact['work_held'] = order['order_kind'] != 'sale' and await active_hold(tx, order_id)
    allocation = None
    if order['order_kind'] != 'sale':
        allocation = decoded(await tx.fetchval('SELECT binding FROM l13_job_bindings WHERE order_id=$1', order_id))
    return exact | {'money': money, 'allocation': allocation}
