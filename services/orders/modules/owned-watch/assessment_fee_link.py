"""Expose the original accepted assessment fee, separately from its collection."""

import asyncio
from uuid import UUID

from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from service_app.assessment_return import CONFIRMED_PAYMENT_ORIGIN
from service_app.maintenance_assessment import AssessmentOffer, assessment, physical_receipt
from service_app.orders_dependencies import service
from service_app.orders_kernel import decoded, dispute_held, lock_order, lock_watch
from service_app.service_work import active_hold
from .native import refuse

router = APIRouter()


def private(value):
    return JSONResponse(value,headers={'Cache-Control':'no-store'})


async def fee_scope(tx, order):
    watch = await lock_watch(tx,order['watch_id'])
    reservation = await assessment(tx,order)
    receipt = await physical_receipt(tx,order) if reservation else None
    row = await tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1',order['id'])
    if receipt is None or row is None:
        raise ConnectionError('assessment_fee_evidence_unavailable')
    if (watch['status']!='reserved' or watch['source_id']!=order['id']
            or watch['revision']!=receipt['watch_revision'] or order.get('buyer_returned_at') is not None
            or await tx.fetchval('SELECT 1 FROM l24_unrepaired_returns WHERE assessment_order_id=$1',order['id'])
            or await tx.fetchval('SELECT 1 FROM l24_custody_records WHERE order_id=$1',str(order['id']))
            or await active_hold(tx,order['id']) or await dispute_held(tx,order['id'])):
        raise refuse('assessment_fee_binding_unavailable',409)
    command = decoded(reservation['command'])
    snapshot = decoded(row['snapshot'])
    fee = AssessmentOffer.model_validate(snapshot.get('assessment_fee_acceptance'))
    if (fee.request_id,fee.request_revision,fee.buyer_id,fee.organization_id,fee.offer_id,fee.offer_revision,
            fee.policy_revision,fee.amount_minor,fee.currency,str(fee.operation_id)) != (
            reservation['request_id'],reservation['request_revision'],order['buyer_id'],order['organization_id'],
            order['quote_id'],row['quote_revision'],snapshot.get('policy_revision'),order['total_minor'],order['currency'],
            command.get('fee_acceptance_operation_id')):
        raise ConnectionError('assessment_fee_binding_changed')
    return receipt,fee


def accepted_fee_view(order,receipt_id,fee):
    fields = ('request_id','request_revision','buyer_id','organization_id','operation_id','offer_id',
              'offer_revision','policy_revision','amount_minor','currency')
    return fee.model_dump(mode='json',include=set(fields)) | {'order_id':str(order['id']),
        'watch_id':str(order['watch_id']),'receipt_id':str(receipt_id)}


async def record_intake_scope(tx,order,receipt,actor_id,scope,source):
    proof = await source.transport.request_fence(tx,'service-operations','/internal/v1/orders-authority',scope,
                                                 method='orders_intake_access',receipt=True)
    allowed = proof.result
    if (not isinstance(allowed,dict) or set(allowed)!={'allowed','assignment_revision'} or allowed['allowed'] is not True
            or type(allowed['assignment_revision']) is not int or allowed['assignment_revision']<1):
        raise PermissionError('assessment_intake_permission_denied')
    prior = await tx.fetchrow('SELECT * FROM l24_assessment_intake_scopes WHERE order_id=$1',order['id'])
    identity = (receipt['receipt_id'],actor_id,order['organization_id'],order['watch_id'])
    if prior is not None and (
            (prior['receipt_id'],prior['actor_id'],prior['organization_id'],prior['watch_id'])!=identity
            or prior['assignment_revision']>allowed['assignment_revision']):
        raise PermissionError('assessment_intake_scope_changed')
    if prior is not None and prior['assignment_revision']==allowed['assignment_revision'] and await tx.fetchval('''SELECT 1
            FROM l24_eligibility_watch_fences WHERE watch_id=$1 AND held_until>clock_timestamp()''',order['watch_id']):
        # A read of the same scope cannot invalidate a live opening lease.
        return
    await tx.execute('''INSERT INTO l24_assessment_intake_scopes VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(order_id) DO UPDATE SET assignment_revision=excluded.assignment_revision,
          source_held_until=excluded.source_held_until''',order['id'],*identity,allowed['assignment_revision'],proof.held_until)


@router.get('/internal/v1/maintenance-assessment-fee-binding')
async def accepted(request: Request, actor_id: UUID, organization_id: UUID, order_id: UUID, receipt_id: UUID):
    service(request,'service-operations')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx,order_id)
            receipt,fee = await fee_scope(tx,order)
            if (receipt['receipt_id'],receipt['received_by'],order['organization_id'])!=(receipt_id,actor_id,organization_id):
                raise PermissionError('assessment_fee_binding_denied')
            source = getattr(request.app.state,'intake_authority',None)
            if source is None or getattr(source,'transport',None) is None:
                raise ConnectionError('assessment_intake_permission_unavailable')
            # Service Operations fences the exact recorded assignment and its
            # own signed Identity R38 grant without calling back into Orders.
            scope = {'actor_id':str(actor_id),'organization_id':str(organization_id),'order_id':str(order_id),
                     'watch_id':str(order['watch_id']),'permission':'assess'}
            await record_intake_scope(tx,order,receipt,actor_id,scope,source)
            return private(accepted_fee_view(order,receipt_id,fee))
    except PermissionError:
        raise refuse('assessment_fee_binding_denied',403) from None
    except (ConnectionError,TimeoutError,ValueError,KeyError):
        raise refuse('assessment_fee_binding_unavailable',503) from None


async def exact_posting(tx,order,fee,receipt):
    if order['state']!='paid_held':
        raise refuse('assessment_fee_not_confirmed',409)
    posting = await tx.fetchval(f'''SELECT g.id FROM l13_journal_groups g JOIN l13_payment_origins origin ON origin.posting_id=g.id
        JOIN l13_payment_attempts a ON a.id=g.attempt_id AND a.order_id=g.order_id
        JOIN {CONFIRMED_PAYMENT_ORIGIN}
        JOIN l24_assessment_checkout_approvals c ON c.order_id=g.order_id AND c.receipt_id=$8
        WHERE g.order_id=$1 AND g.currency='USD' AND g.simulated IS TRUE AND g.total_minor=$2 AND g.posted_at>=$3
          AND a.state='confirmed' AND a.buyer_id=$4 AND a.quote_id=$5 AND a.quote_revision=$6
          AND a.currency='USD' AND a.total_minor=$2
          AND c.confirmation @> jsonb_build_object('state','confirmed','order_id',$1::uuid,
            'watch_revision',$7::bigint,'custody_receipt_id',$8::uuid,'watch_id',$9::uuid,
            'request_id',$10::uuid,'request_revision',$11::bigint,'organization_id',$12::uuid,
            'custody_receipt_revision',$13::bigint,'incident_revision',$14::bigint)
          AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations_active r WHERE r.order_id=$1)
          AND NOT EXISTS(SELECT 1 FROM l13_money_operations m WHERE m.order_id=$1 AND m.kind IN ('refund','release')
                         AND m.state<>'declined')''',order['id'],fee.amount_minor,receipt['received_at'],order['buyer_id'],
        fee.offer_id,fee.offer_revision,receipt['watch_revision'],receipt['receipt_id'],order['watch_id'],
        fee.request_id,fee.request_revision,order['organization_id'],receipt['receipt_revision'],receipt['incident_revision'])
    if posting is None:
        raise refuse('assessment_fee_not_confirmed',409)
    return posting


@router.get('/internal/v1/repair-assessment-fee-link/{assessment_order_id}')
async def paid(assessment_order_id: UUID, request: Request, case_id: UUID, case_revision: int,
               buyer_id: UUID, organization_id: UUID):
    service(request,'pricing')
    if case_revision<1:
        raise refuse('assessment_case_invalid',422)
    try:
        async with asyncio.timeout(3):
            source = getattr(request.app.state,'intake_authority',None)
            if source is None:
                raise ConnectionError('assessment_case_unavailable')
            # The diagnosis reader itself may use current Orders intake reads.
            # Obtain it before taking the native lock, then match the whole immutable generation.
            diagnosis = await source.transport.request_json('service-operations','GET',
                f'/internal/v1/service-cases/{case_id}/diagnosis')
            async with unit_of_work(request.app.state.pool,lock_key=f'assessment-case:{case_id}:{case_revision}') as tx:
                order = await lock_order(tx,assessment_order_id)
                if (order['buyer_id'],order['organization_id'])!=(buyer_id,organization_id):
                    raise PermissionError('assessment_fee_binding_denied')
                receipt,fee = await fee_scope(tx,order)
                result = {'assessment_order_id':str(assessment_order_id),'case_id':str(case_id),'case_revision':case_revision,
                    'buyer_id':str(buyer_id),'organization_id':str(organization_id),'assessment_offer_id':str(fee.offer_id),
                    'assessment_offer_revision':fee.offer_revision,'assessment_fee_acceptance_operation_id':str(fee.operation_id),
                    'assessment_request_id':str(fee.request_id),'assessment_request_revision':fee.request_revision}
                expected = result | {'receipt_id':str(receipt['receipt_id']),'receipt_revision':receipt['receipt_revision'],
                    'watch_id':str(order['watch_id']),'watch_revision':receipt['watch_revision'],
                    'incident_revision':receipt['incident_revision'],'status':'diagnosed','current':True}
                if not isinstance(diagnosis,dict) or any(type(diagnosis.get(key)) is not type(value) or diagnosis[key]!=value
                                                         for key,value in expected.items()):
                    raise PermissionError('assessment_case_binding_changed')
                posting = await exact_posting(tx,order,fee,receipt)
                await tx.execute('INSERT INTO l24_paid_assessment_case_links VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
                                 case_id,case_revision,assessment_order_id,posting)
                linked = await tx.fetchrow('SELECT assessment_order_id,assessment_posting_id FROM l24_paid_assessment_case_links '
                                           'WHERE case_id=$1 AND case_revision=$2',case_id,case_revision)
                if linked is None or tuple(linked.values())!=(assessment_order_id,posting):
                    raise PermissionError('assessment_case_binding_changed')
                # Pricing's published paid DTO includes this fixed null field, not a duty alternative.
                return private(result | {'assessment_policy_revision':fee.policy_revision,'assessment_fee_minor':fee.amount_minor,
                                         'assessment_posting_id':str(posting),'assessment_duty_id':None,
                                         'fee_state':'paid','currency':'USD'})
    except PermissionError:
        raise refuse('assessment_fee_binding_denied',403) from None
    except (ConnectionError,TimeoutError,ValueError,KeyError):
        raise refuse('assessment_fee_binding_unavailable',503) from None
