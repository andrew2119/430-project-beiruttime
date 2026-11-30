"""Native unpaid or paid assessment return and outstanding assessment duty."""

from uuid import UUID

from bt_contracts_core.errors import PublicError
from pydantic import StrictBool, ValidationError

from .maintenance_assessment import AssessmentOffer
from .orders_kernel import decoded


# The origin foreign key alone does not establish the outcome or the attempt.
# Keep the same full callback binding as the payment-origin backfill.
CONFIRMED_PAYMENT_ORIGIN = '''l13_payment_callbacks cb ON cb.event_id=origin.confirmation_event_id
    AND cb.attempt_id=a.id AND a.state='confirmed' AND cb.outcome @> jsonb_build_object(
        'status','succeeded','code','confirmed','paid',true,
        'attempt',jsonb_build_object('id',a.id,'order_id',a.order_id,'buyer_id',a.buyer_id,
            'quote_id',a.quote_id,'quote_revision',a.quote_revision,'route',a.route,'reference',a.reference,
            'currency',a.currency,'total_minor',a.total_minor,'state','confirmed','simulated',true))'''


async def handback_projection(tx, order):
    row = await tx.fetchrow('''SELECT a.request_id,a.request_revision,u.repair_order_id,u.instruction_id,
        h.operation_id,h.receipt_id,h.buyer_id,h.received_at,h.attestation FROM l24_assessment_handoffs h
        JOIN l24_unrepaired_returns u ON u.assessment_order_id=h.order_id AND u.instruction_id=h.approval_id
            AND u.instruction_revision=h.approval_revision
        JOIN l24_maintenance_assessments a ON a.order_id=h.order_id
        JOIN l24_maintenance_assessment_receipts r ON r.order_id=h.order_id AND r.receipt_id=h.receipt_id
        WHERE h.order_id=$1 AND h.buyer_id=$2 AND h.command @> jsonb_build_object(
            'operation_id',h.operation_id,'order_id',h.order_id,'request_id',a.request_id,
            'original_receipt_id',r.receipt_id,'watch_id',$3::uuid)
          AND h.attestation @> jsonb_build_object('kind','unrepaired_handback','order_id',h.order_id,
            'operation_id',h.operation_id,'request_id',a.request_id,'request_revision',a.request_revision,
            'buyer_id',h.buyer_id,'organization_id',$4::uuid,'watch_id',$3::uuid)''',
        order['id'],order['buyer_id'],order['watch_id'],order['organization_id'])
    if row is None or row['attestation'] is None:
        return None
    public_fields = ('request_id','request_revision','repair_order_id','instruction_id','operation_id','receipt_id','buyer_id')
    return {key:str(row[key]) if isinstance(row[key],UUID) else row[key] for key in public_fields} | {
        'assessment_order_id':str(order['id']),'watch_id':str(order['watch_id']),
        'organization_id':str(order['organization_id']),'received_at':row['received_at'].isoformat(),
        'state':'returned_unrepaired','attestation':decoded(row['attestation'])}


def original_offer(fee):
    snapshot = decoded(fee['snapshot'])
    command = decoded(fee['reservation_command'])
    try:
        offer = AssessmentOffer.model_validate(snapshot.get('assessment_fee_acceptance'))
    except (AttributeError, ValidationError):
        raise PermissionError('assessment_fee_scope_changed') from None
    expected_command = {'request_id':str(offer.request_id),'request_revision':offer.request_revision,
        'fee_acceptance_operation_id':str(offer.operation_id),'quote_id':str(offer.offer_id),
        'quote_revision':offer.offer_revision,'organization_id':str(offer.organization_id),'watch_id':str(fee['watch_id'])}
    offer_binding = (offer.request_id,offer.request_revision,offer.offer_id,offer.offer_revision,offer.buyer_id,
                     offer.organization_id,offer.amount_minor,offer.currency,offer.policy_revision)
    native_binding = (fee['request_id'],fee['request_revision'],fee['quote_id'],fee['quote_revision'],fee['buyer_id'],
                      fee['organization_id'],fee['fee_minor'],fee['currency'],snapshot.get('policy_revision'))
    if (not isinstance(command,dict) or any(type(command.get(k)) is not type(v) or command[k]!=v
            for k,v in expected_command.items()) or offer_binding!=native_binding
            or type(snapshot.get('policy_revision')) is not int
            or offer.offer_id!=fee['order_quote_id'] or offer.amount_minor!=fee['total_minor']):
        raise PermissionError('assessment_fee_scope_changed')
    return offer


async def settlement_proof(tx, order, movement, money, fee, source):
    handback = await handback_projection(tx,order)
    if handback is None or handback['operation_id']!=str(movement.source_id):
        raise PermissionError('assessment_handback_unavailable')
    accepted = original_offer(fee)
    if ((accepted.offer_id,accepted.offer_revision,accepted.buyer_id,accepted.organization_id,accepted.amount_minor) != (
            movement.quote_id,movement.quote_revision,order['buyer_id'],order['organization_id'],movement.amount_minor)
            or (handback['request_id'],handback['request_revision']) != (str(accepted.request_id),accepted.request_revision)):
        raise PermissionError('assessment_fee_scope_changed')
    # current_fee selects the unique native payment slot under this order lock.
    if fee['posting_id'] is None or fee['attempt_id'] is None or fee['confirmation_event_id'] is None:
        raise PermissionError('assessment_collection_changed')
    bound = {'movement':movement,'money':money,'handback_id':movement.source_id,'accepted_offer':accepted,
             'payment_operation_id':fee['attempt_id'],'posted_fee_minor':accepted.amount_minor}
    if await source.read('assessment_fee_settlement',StrictBool,tx,bound,binding=bound) is not True:
        raise PermissionError('assessment_fee_not_authorized')


async def current_fee(tx, order_id):
    row = await tx.fetchrow(f'''SELECT c.*,h.operation_id AS handback_id,h.received_at,
        g.id AS posting_id,g.attempt_id,cb.event_id AS confirmation_event_id,q.quote_revision,q.quote_id,q.snapshot,
        o.buyer_id,o.organization_id,o.watch_id,o.total_minor,o.currency,o.quote_id AS order_quote_id,o.state AS order_state,
        r.request_id,r.request_revision,r.command AS reservation_command,
        EXISTS(SELECT 1 FROM l13_payment_attempts a WHERE a.order_id=c.assessment_order_id
            AND a.state IN ('pending','held')) AS uncertain,
        EXISTS(SELECT 1 FROM l13_money_reconciliations_active r WHERE r.order_id=c.assessment_order_id) AS review,
        EXISTS(SELECT 1 FROM l13_money_reconciliations_active r WHERE r.order_id=c.assessment_order_id AND NOT EXISTS (
            SELECT 1 FROM l13_release_recovery_checks k WHERE k.event_id=r.event_id AND r.operation_id=c.release_operation_id
        )) AS unrelated_review,
        m.state AS settlement_state
        FROM l24_assessment_fee_closures c JOIN l24_assessment_handoffs h ON h.order_id=c.assessment_order_id
        JOIN l24_maintenance_assessments r ON r.order_id=c.assessment_order_id
        JOIN l08_orders o ON o.id=c.assessment_order_id AND o.order_kind='service_job'
        JOIN l13_order_quotes q ON q.order_id=c.assessment_order_id
        LEFT JOIN l13_journal_groups g ON g.order_id=c.assessment_order_id
        LEFT JOIN l13_payment_origins origin ON origin.posting_id=g.id
        LEFT JOIN l13_payment_attempts a ON a.id=g.attempt_id AND a.order_id=g.order_id
            AND a.buyer_id=o.buyer_id AND a.quote_id=q.quote_id AND a.quote_revision=q.quote_revision
            AND a.currency=g.currency AND g.currency='USD' AND g.simulated IS TRUE
            AND a.total_minor=g.total_minor AND g.total_minor=c.fee_minor
        LEFT JOIN {CONFIRMED_PAYMENT_ORIGIN}
        LEFT JOIN l13_money_operations m ON m.id=c.release_operation_id AND m.kind='release'
        WHERE c.assessment_order_id=$1''', order_id)
    if row is None:
        return None
    fee = dict(row)
    unverified = (fee['posting_id'] is not None or fee['order_state']=='paid_held') and fee['confirmation_event_id'] is None
    try:
        original_offer(fee)
    except PermissionError:
        unverified = True
    if unverified or await handback_projection(tx, fee | {'id':order_id}) is None:
        # A suspect posting or handback is neither a collection nor an invitation to debit again.
        fee.update(review=True, unrelated_review=True)
    return fee


def fee_view(row):
    if row['fee_minor'] == 0:
        state = 'not_due'
    elif row['review'] or row['uncertain']:
        state = 'reconciliation_required'
    elif row['posting_id'] is None:
        state = 'outstanding'
    elif row['settlement_state'] == 'confirmed':
        state = 'settled'
    else:
        state = 'collected_held'
    return {'state': state, 'fee_minor': row['fee_minor'], 'assessment_order_id': str(row['assessment_order_id']),
            'recovery_operator_id': str(row['recovery_operator_id']), 'next_review_at': row['next_review_at'].isoformat(),
            'settlement_operation_id': str(row['release_operation_id']) if row['release_operation_id'] else None}


async def outstanding_attempt(tx, order, route):
    if order.get('order_kind') != 'service_job' or order.get('buyer_returned_at') is None:
        return False
    fee = await current_fee(tx, order['id'])
    if fee is None or fee_view(fee)['state'] != 'outstanding':
        raise PublicError('assessment_fee_unavailable', 'The original fee is not available for another attempt.', status=409)
    saved = await tx.fetchrow('''SELECT r.route FROM l24_saved_assessment_payment_routes r
        JOIN l08_orders o ON o.id=r.source_order_id AND o.buyer_id=r.buyer_id
        WHERE r.buyer_id=$1 FOR SHARE OF r''', order['buyer_id'])
    if saved is None or saved['route'] != route:
        raise PublicError('assessment_saved_method_required', 'Choose the saved simulated assessment method.', status=409)
    return True


async def returning_callback(tx, order, attempt):
    if order.get('order_kind') != 'service_job' or order.get('buyer_returned_at') is None:
        return False
    fee = await current_fee(tx, order['id'])
    if (fee is None or fee['fee_minor'] <= 0 or fee['posting_id'] is not None or fee['review']
            or (attempt['order_id'],attempt['buyer_id'],attempt['currency'],attempt['total_minor'],
                attempt['quote_id'],attempt['quote_revision']) != (
                order['id'],order['buyer_id'],'USD',fee['fee_minor'],fee['quote_id'],fee['quote_revision'])):
        raise PermissionError('assessment_fee_binding_changed')
    return True


async def initiate_expired_repair(tx, repair, revision):
    from json import dumps
    from uuid import NAMESPACE_URL, uuid5

    row = await tx.fetchrow('''SELECT t.assessment_order_id,o.buyer_id FROM l24_assessment_repair_transitions t
        JOIN l08_orders o ON o.id=t.assessment_order_id AND o.commitment_successor_id=t.repair_order_id
        WHERE t.repair_order_id=$1 AND NOT EXISTS(SELECT 1 FROM l21_brand_jobs j WHERE j.order_id=$1)''', repair['id'])
    if row is None:
        return
    decision = uuid5(NAMESPACE_URL, f'orders/repair-expiry/{repair["id"]}/{revision}')
    scope = {'assessment_order_id': str(row['assessment_order_id']), 'repair_order_id': str(repair['id']),
             'operation_id': str(decision), 'revision': revision, 'recipient_id': str(row['buyer_id']),
             'source': 'repair_order_expiry', 'state': 'awaiting_handback'}
    await tx.execute('''INSERT INTO l24_unrepaired_returns VALUES($1,$2,$3,$4,'repair_order_expiry',$5::jsonb)
        ON CONFLICT(assessment_order_id) DO NOTHING''', row['assessment_order_id'], repair['id'], decision, revision, dumps(scope))


async def assessment_release_receipt(tx, movement):
    if movement.kind != 'release':
        return None
    row = await current_fee(tx, movement.order_id)
    if row is None or row['release_operation_id'] != movement.operation_id:
        return None
    stored = decoded(row['release_binding'])
    if stored != movement.model_dump(mode='json') or (row['handback_id'], row['quote_id'], row['quote_revision']) != (
          movement.source_id, movement.quote_id, movement.quote_revision) or movement.source_revision != 1:
        raise PermissionError('assessment_fee_settlement_changed')
    if row['fee_minor'] != movement.amount_minor or row['posting_id'] is None or row['unrelated_review'] or row['uncertain']:
        raise PermissionError('assessment_fee_settlement_held')
    return row
