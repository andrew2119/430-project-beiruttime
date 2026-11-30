"""Unpaid maintenance reservation, physical custody and payment admission."""

import asyncio
import json
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from bt_contracts.orders.journal.v2 import AcceptedMoney, percentage
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import require_scope
from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt

from service_app.assessment_return import current_fee, fee_view
from service_app.authority_transport import AssessmentDesignationPending
from service_app.custody_receipts import accepted_receipt_deadline
from service_app.exact_quote import retain
from service_app.job_delivery_terms import JobReturnTerms, current_terms
from service_app.maintenance_assessment import accepted_offer, assessment, physical_receipt, receipt_view, verify_confirmation
from service_app.marketplace_admission import require_admission
from service_app.orders_dependencies import principal, require_marketplace_activity, service
from service_app.orders_kernel import audit, decoded, dispute_held, lock_order, lock_watch, order_fact
from service_app.payment_notices import ensure_payment_notice
from service_app.physical_attestations import evidence
from service_app.request_body import command_body
from .native import ownership, refuse

router = APIRouter()


class Reservation(Contract):
    operation_id: UUID
    request_id: UUID
    request_revision: StrictInt = Field(ge=1, lt=2**31)
    watch_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    brand_id: UUID
    organization_id: UUID
    quote_id: UUID
    quote_revision: StrictInt = Field(ge=1)
    fee_acceptance_operation_id: UUID
    return_terms: JobReturnTerms | None = None


class ReservationAuthority(Contract):
    allowed: Literal[True]
    request: Reservation
    buyer_id: UUID
    seller_id: UUID
    responsible_operator_id: UUID
    seller_type: Literal['brand', 'dealer']


class CollectionSite(Contract):
    request_id: UUID
    request_revision: StrictInt = Field(ge=1)
    organization_id: UUID
    brand_id: UUID
    address: str = Field(min_length=3,max_length=1000)


class QuoteDisposition(Contract):
    decision_id: UUID
    decision_revision: StrictInt = Field(ge=1)
    request_id: UUID
    request_revision: StrictInt = Field(ge=1)
    assessment_order_id: UUID
    quote_id: UUID
    quote_revision: StrictInt = Field(ge=1)
    state: Literal['declined','expired']


class OpenReturn(Contract):
    quote_id: UUID | None = None
    quote_revision: StrictInt | None = Field(default=None, ge=1)


class ReturnHandoff(Contract):
    operation_id: UUID
    request_id: UUID
    order_id: UUID
    original_receipt_id: UUID
    watch_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    expected_order_revision: StrictInt = Field(ge=1)
    evidence_id: UUID
    received_at: AwareDatetime
    return_mode: Literal['collect','deliver']
    return_address: str = Field(min_length=3,max_length=1000)


class ReturnApproval(Contract):
    allowed: Literal[True]
    operation_id: UUID
    revision: StrictInt = Field(ge=1)
    command: ReturnHandoff
    buyer_id: UUID


class Received(Contract):
    operation_id: UUID
    request_id: UUID
    order_id: UUID
    watch_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    expected_order_revision: StrictInt = Field(ge=1)
    evidence_id: UUID
    received_at: AwareDatetime


def answer(value, status=200):
    return JSONResponse(value, status_code=status, headers={'Cache-Control': 'no-store'})


def require_buyer(actor, order=None):
    if (actor.actor.organization_id is not None or 'buyer' not in actor.roles
            or (order is not None and actor.actor.subject_id != order['buyer_id'])):
        raise refuse('assessment_denied', 403)


def assessment_receipt_binding(command, order, retained, staff, previous, attestation):
    # The deployed R38 receiver checks three independently bound evidence references.
    if attestation.get('evidence_id') != str(command.evidence_id):
        raise PermissionError('assessment_receipt_evidence_changed')
    return {'command':command.model_dump(mode='json'),'actor_id':staff,'buyer_id':order['buyer_id'],
            'organization_id':order['organization_id'],'brand_id':retained['brand_id'],
            'request_revision':retained['request_revision'],'replay':previous is not None,
            'evidence_id':UUID(attestation['evidence_id']),'attestation':attestation}


async def authority(request, tx, method, schema, binding):
    port = getattr(request.app.state, 'intake_authority', None)
    if port is None:
        raise ConnectionError('assessment_authority_unavailable')
    return await port.read(method, schema, tx, binding, binding=binding)


@router.post('/v1/maintenance-assessment-reservations')
async def reserve(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    require_buyer(actor)
    body = await command_body(request, Reservation)
    if idempotency_key != str(body.operation_id):
        raise refuse('operation_key_mismatch', 422)
    buyer = actor.actor.subject_id
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool,
              lock_key='maintenance-request-reservation:' + str(body.request_id)) as tx:
            prior = await tx.fetchrow('SELECT * FROM l24_maintenance_assessments WHERE request_id=$1', body.request_id)
            if prior:
                order = await lock_order(tx, prior['order_id'])
                require_buyer(actor, order)
                previous = decoded(prior['command'])
                if previous != body.model_dump(mode='json', exclude_none=True):
                    raise refuse('operation_conflict', 409)
                from fastapi.encoders import jsonable_encoder
                return answer({'operation_id': str(body.operation_id), 'order': jsonable_encoder(order_fact(order))})
            if body.return_terms is None or body.return_terms.recipient_id != buyer:
                raise refuse('job_return_terms_required',422)
            require_marketplace_activity(actor)
            purchase, receipt, watch = await ownership(tx, buyer, body.watch_id, body.watch_revision, title_only=True)
            if purchase['buyer_id'] != buyer:
                raise PermissionError('maintenance_title_denied')
            existing = watch['status'] == 'reserved' and watch['source_id'] == purchase['id']
            if existing:
                deadline = accepted_receipt_deadline(receipt, 72)
                if (deadline is None or deadline > await tx.fetchval('SELECT clock_timestamp()') or not await tx.fetchval(
                    '''SELECT EXISTS(SELECT 1 FROM l13_money_operations m JOIN l13_journal_postings p
                          ON p.movement_id=m.id AND p.order_id=m.order_id WHERE m.order_id=$1
                          AND m.kind='release' AND m.state='confirmed')''', purchase['id'])):
                    raise refuse('purchase_still_held', 409)
            elif watch['status'] not in ('available','buyer_owned'):
                raise refuse('watch_committed', 409)
            await require_admission(tx, request, actor)
            offer = await accepted_offer(tx, getattr(request.app.state, 'intake_authority', None),
                                         body.model_dump(mode='json'), buyer)
            commercial = body.model_copy(update={'return_terms':None})
            decision = await authority(request, tx, 'maintenance_assessment_reservation', ReservationAuthority,
                {'request': commercial.model_dump(mode='json',exclude_none=True), 'buyer_id': buyer,
                 'title_holder_id': purchase['buyer_id'], 'accepted_offer': offer})
            if (decision.request != commercial or decision.buyer_id != buyer or decision.seller_id == buyer
                    or decision.responsible_operator_id in (buyer, decision.seller_id)):
                raise PermissionError('assessment_binding_denied')
            if body.return_terms.mode=='collect':
                port = getattr(request.app.state,'intake_authority',None)
                site_scope = {key:getattr(body,key) for key in ('request_id','request_revision','organization_id','brand_id')}
                site = CollectionSite.model_validate(await port.transport.request_fence(tx,'catalog',
                    '/internal/v1/maintenance-collection-site-fences',site_scope))
                if site.model_dump(exclude={'address'})!=site_scope or site.address!=body.return_terms.address:
                    raise PermissionError('job_collection_site_changed')
            fee = percentage(offer.amount_minor, 500)
            money = AcceptedMoney(order_kind='service_job', currency='USD', price_minor=offer.amount_minor,
                buyer_fee_minor=0, seller_commission_minor=fee, seller_net_minor=offer.amount_minor-fee,
                shipping_minor=0, tax_minor=0, payable_minor=offer.amount_minor, refundable_max_minor=offer.amount_minor)
            order_id = uuid4()
            if existing and not await tx.fetchval('UPDATE l08_orders SET commitment_successor_id=$2 WHERE id=$1 '
                    'AND commitment_successor_id IS NULL RETURNING id', purchase['id'], order_id):
                raise refuse('watch_committed', 409)
            order = await tx.fetchrow('''INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,organization_id,
                quote_id,state,currency,total_minor,deadline,is_demo,order_kind)
                VALUES($1,$2,$3,$4,$5,$6,$7,'awaiting_notification','USD',$8,NULL,$9,'service_job') RETURNING *''',
                order_id, body.watch_id, watch['listing_id'], buyer, decision.seller_id, body.organization_id,
                body.quote_id, money.payable_minor, watch['is_demo'])
            quote = money.model_dump(mode='json') | {'id': str(body.quote_id), 'owner_id': str(buyer),
                'revision': body.quote_revision, 'policy_revision': offer.policy_revision,
                'assessment_fee_acceptance': offer.model_dump(mode='json')}
            await retain(tx, order, quote, watch['listing_revision'], decision.seller_type)
            await tx.execute('INSERT INTO l24_maintenance_assessments VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',
                order_id, body.operation_id, body.request_id, body.request_revision, body.brand_id,
                body.watch_revision, body.model_dump_json(exclude_none=True))
            await tx.execute('INSERT INTO l24_job_delivery_terms(assessment_order_id,operation_id,terms) VALUES($1,$2,$3::jsonb)',
                             order_id,body.operation_id,body.return_terms.model_dump_json())
            await tx.execute('UPDATE l08_watches SET status=\'reserved\',source_id=$2,source_kind=\'service_job\','
                             'revision=revision+1 WHERE id=$1', body.watch_id, order_id)
            await tx.execute('INSERT INTO l13_payment_recovery_assignments VALUES($1,$2)', order_id, decision.responsible_operator_id)
            await audit(tx, order_id, 'user:' + str(buyer), 'assessment-reserved', 'Unpaid maintenance assessment', order['revision'])
            from fastapi.encoders import jsonable_encoder
            return answer({'operation_id': str(body.operation_id), 'order': jsonable_encoder(order_fact(order))}, 201)
    except AssessmentDesignationPending:
        raise refuse('assessment_waiting_for_business',503) from None
    except PermissionError:
        raise refuse('assessment_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('assessment_unavailable', 503) from None


@router.get('/v1/maintenance-assessment-reservations/{operation_id}')
async def lookup(operation_id: UUID, request: Request, actor=Depends(principal)):
    require_buyer(actor)
    row = await request.app.state.pool.fetchrow('''SELECT o.* FROM l24_maintenance_assessments a
        JOIN l08_orders o ON o.id=a.order_id WHERE a.operation_id=$1 AND o.buyer_id=$2''', operation_id, actor.actor.subject_id)
    if row is None:
        raise refuse('operation_unknown', 404)
    from fastapi.encoders import jsonable_encoder
    return answer({'operation_id': str(operation_id), 'order': jsonable_encoder(order_fact(row))})


@router.post('/v1/maintenance-assessment-receipts')
async def receive(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    body = await command_body(request, Received)
    if idempotency_key != str(body.operation_id):
        raise refuse('operation_key_mismatch', 422)
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, body.order_id)
            require_scope(actor, 'orders.intake', order['organization_id'])
            staff = actor.actor.subject_id
            retained = await assessment(tx, order)
            watch = await lock_watch(tx, order['watch_id'])
            if (not retained or retained['request_id'] != body.request_id or watch['id'] != body.watch_id
                    or watch['source_id'] != order['id'] or watch['status'] != 'reserved'
                    or watch['revision'] != body.watch_revision or staff == order['buyer_id']):
                raise refuse('assessment_binding_changed', 409)
            previous = await physical_receipt(tx, order)
            attestation = await evidence(tx, body.evidence_id, operation_id=body.operation_id,
                kind='assessment_receipt', request_id=body.request_id, request_revision=retained['request_revision'],
                order_id=order['id'], watch_id=watch['id'], watch_revision=watch['revision'], buyer_id=order['buyer_id'],
                organization_id=order['organization_id'], signer_id=staff, recipient_id=staff, received_at=body.received_at)
            binding = assessment_receipt_binding(body,order,retained,staff,previous,attestation)
            proof = await authority(request,tx,'maintenance_assessment_receipt',dict,binding)
            if set(proof)!={'allowed'} or proof['allowed'] is not True:
                raise PermissionError('assessment_receipt_denied')
            if previous:
                if previous['received_by'] != staff or decoded(previous['command']) != body.model_dump(mode='json'):
                    raise refuse('operation_conflict', 409)
                return answer(receipt_view(order, staff, previous))
            if (order['state'] != 'awaiting_notification' or order['revision'] != body.expected_order_revision
                    or body.received_at > await tx.fetchval('SELECT clock_timestamp()')):
                raise refuse('assessment_binding_changed', 409)
            row = await tx.fetchrow('''INSERT INTO l24_maintenance_assessment_receipts(receipt_id,order_id,received_by,
                watch_revision,receipt_revision,received_at,command) VALUES($1,$2,$3,$4,1,$5,$6::jsonb)
                ON CONFLICT DO NOTHING RETURNING *''', body.operation_id, order['id'], staff, watch['revision'],
                body.received_at, body.model_dump_json())
            if row is None:
                raise refuse('operation_conflict', 409)
            await audit(tx, order['id'], 'user:' + str(staff), 'assessment-received', 'Physical watch received before assessment', 1)
            return answer(receipt_view(order, staff, row), 201)
    except PermissionError:
        raise refuse('assessment_receipt_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('assessment_receipt_unavailable', 503) from None


@router.get('/internal/v1/maintenance-precharge-custody')
async def precharge(request: Request, actor_id: UUID, organization_id: UUID, request_id: UUID, order_id: UUID, receipt_id: UUID):
    service(request, 'service-operations')
    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, order_id)
        if order['organization_id'] != organization_id:
            raise refuse('assessment_denied', 403)
        retained = await assessment(tx, order)
        watch = await lock_watch(tx, order['watch_id'])
        receipt = await physical_receipt(tx, order) if retained else None
        if (not retained or retained['request_id'] != request_id or not receipt
                or receipt['received_by'] != actor_id or receipt['receipt_id'] != receipt_id
                or watch['source_id'] != order_id or watch['status'] != 'reserved' or watch['revision'] != receipt['watch_revision']
                or order['state'] not in ('awaiting_notification','awaiting_payment')
                or await tx.fetchval('SELECT 1 FROM l13_payment_attempts WHERE order_id=$1', order_id)):
            raise refuse('current_receipt_required', 409)
        if (await tx.fetchval('SELECT 1 FROM l24_assessment_handoffs WHERE order_id=$1', order_id)
                or await tx.fetchval('SELECT 1 FROM l24_custody_records WHERE order_id=$1', str(order_id))
                or await dispute_held(tx, order_id)):
            raise refuse('current_receipt_required', 409)
        fact = receipt_view(order, actor_id, receipt)
        return answer({key: value for key, value in fact.items() if key not in ('receipt_id','receipt_revision','current')}
            | {'id': fact['receipt_id'], 'revision': fact['receipt_revision'], 'valid': True,
               'current_watch_id': str(watch['id']), 'current_watch_revision': watch['revision'],
               'current_incident_revision': 0, 'request_id': str(request_id),
               'title_holder_id': str(order['buyer_id']), 'brand_id': str(retained['brand_id']), 'precharge': True})


@router.post('/v1/orders/{order_id}/maintenance-assessment-payment')
async def enable_payment(order_id: UUID, request: Request, actor=Depends(principal)):
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, order_id)
            require_buyer(actor, order)
            if await assessment(tx, order) is None:
                raise refuse('assessment_unknown', 404)
            if await tx.fetchval('SELECT 1 FROM l24_assessment_checkout_approvals WHERE order_id=$1', order_id):
                return answer({'order_id': str(order_id), 'state': order['state']})
            if order['state'] != 'awaiting_notification':
                raise refuse('assessment_checkout_state_invalid', 409)
            proof = await verify_confirmation(tx, order, getattr(request.app.state, 'intake_authority', None))
            await tx.execute('INSERT INTO l24_assessment_checkout_approvals VALUES($1,$2,$3::jsonb)',
                             order_id, proof.custody_receipt_id, proof.model_dump_json())
            await ensure_payment_notice(tx, order, request.state.request_id)
            return answer({'order_id': str(order_id), 'state': order['state']})
    except PermissionError:
        raise refuse('assessment_confirmation_required', 409) from None
    except (ConnectionError, TimeoutError):
        raise refuse('assessment_confirmation_unavailable', 503) from None


@router.post('/v1/maintenance-assessments/{order_id}/unrepaired-return')
async def open_return(order_id: UUID, request: Request, actor=Depends(principal)):
    body = await command_body(request, OpenReturn)
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, order_id)
            require_buyer(actor, order)
            retained = await assessment(tx, order)
            if retained is None:
                raise refuse('assessment_unknown', 404)
            prior = await tx.fetchrow('SELECT * FROM l24_unrepaired_returns WHERE assessment_order_id=$1', order_id)
            if prior:
                return answer(decoded(prior['scope']))
            successor = order['commitment_successor_id']
            if successor is not None:
                repair = await lock_order(tx, successor)
                if (repair['state'] != 'expired_fenced' or repair['deadline'] is None
                        or repair['deadline'] > await tx.fetchval('SELECT clock_timestamp()')
                        or await tx.fetchval('SELECT 1 FROM l21_brand_jobs WHERE order_id=$1', successor)
                        or not await tx.fetchval('SELECT 1 FROM l24_assessment_repair_transitions WHERE repair_order_id=$1 AND assessment_order_id=$2', successor, order_id)):
                    raise refuse('repair_not_returnable', 409)
                source, revision = 'repair_order_expiry', repair['revision']
                decision = uuid5(NAMESPACE_URL, f'orders/repair-expiry/{successor}/{revision}')
            else:
                if body.quote_id is None or body.quote_revision is None:
                    raise refuse('quote_disposition_required',422)
                port = getattr(request.app.state,'intake_authority',None)
                if port is None:
                    raise ConnectionError('quote_disposition_unavailable')
                selected = {'request_id':retained['request_id'],'request_revision':retained['request_revision'],
                            'assessment_order_id':order_id,'quote_id':body.quote_id,'quote_revision':body.quote_revision}
                proof = QuoteDisposition.model_validate(await port.transport.request_fence(tx,'pricing',
                    '/internal/v1/repair-unrepaired-return-fences',selected))
                if any(getattr(proof,name)!=value for name,value in selected.items()):
                    raise PermissionError('quote_disposition_changed')
                source,decision,revision = 'repair_quote',proof.decision_id,proof.decision_revision
            scope = {'assessment_order_id': str(order_id), 'repair_order_id': str(successor) if successor else None,
                     'operation_id': str(decision), 'revision': revision, 'recipient_id': str(order['buyer_id']),
                     'source': source, 'state': 'awaiting_handback'}
            await tx.execute('INSERT INTO l24_unrepaired_returns VALUES($1,$2,$3,$4,$5,$6::jsonb)',
                             order_id, successor, decision, revision, source, json.dumps(scope))
            return answer(scope)
    except PermissionError:
        raise refuse('unrepaired_return_denied', 403) from None
    except (ValueError, ConnectionError, TimeoutError):
        raise refuse('unrepaired_return_unavailable', 503) from None


@router.post('/v1/maintenance-assessment-handoffs')
async def handback(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    body = await command_body(request, ReturnHandoff)
    if idempotency_key != str(body.operation_id):
        raise refuse('operation_key_mismatch', 422)
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, body.order_id)
            require_buyer(actor, order)
            retained = await assessment(tx, order)
            if not retained or retained['request_id'] != body.request_id:
                raise refuse('assessment_unknown', 404)
            prior = await tx.fetchrow('SELECT operation_id,command FROM l24_assessment_handoffs WHERE order_id=$1', order['id'])
            if prior:
                if prior['operation_id'] != body.operation_id or decoded(prior['command']) != body.model_dump(mode='json'):
                    raise refuse('operation_conflict', 409)
                fee = await current_fee(tx, order['id'])
                return answer({'operation_id': str(body.operation_id), 'state': 'returned', 'fee': fee_view(fee) if fee else None})
            instruction = await tx.fetchrow('SELECT * FROM l24_unrepaired_returns WHERE assessment_order_id=$1', order['id'])
            if instruction is None:
                raise refuse('unrepaired_return_required', 409)
            successor = order['commitment_successor_id']
            repair = await lock_order(tx, successor) if successor else None
            watch = await lock_watch(tx, order['watch_id'])
            physical = await physical_receipt(tx, order)
            now = await tx.fetchval('SELECT clock_timestamp()')
            if (not physical or physical['receipt_id'] != body.original_receipt_id
                    or (body.watch_id, body.watch_revision, watch['source_id'], watch['status']) != (
                        watch['id'], watch['revision'], successor or order['id'], 'reserved')
                    or instruction['repair_order_id'] != successor or body.expected_order_revision != order['revision']
                    or not physical['received_at'] <= body.received_at <= now):
                raise refuse('assessment_custody_changed', 409)
            if await tx.fetchval('SELECT 1 FROM l24_custody_records WHERE order_id=$1', str(order['id'])):
                raise refuse('assessment_custody_held', 409)
            if await dispute_held(tx, order['id']):
                raise refuse('assessment_custody_held', 409)
            if repair is not None:
                from service_app.carried_custody import carried_custody
                carried = await carried_custody(tx, repair['id'], watch['id'], watch['revision'])
                if (not carried or carried['assessment_receipt_id'] != str(physical['receipt_id'])
                        or await tx.fetchval('SELECT 1 FROM l21_brand_jobs WHERE order_id=$1', repair['id'])
                        or await tx.fetchval('SELECT 1 FROM l24_custody_records WHERE order_id=$1', str(repair['id']))
                        or await dispute_held(tx, repair['id'])):
                    raise refuse('assessment_custody_changed', 409)
            elif physical['watch_revision'] != watch['revision']:
                raise refuse('assessment_custody_changed', 409)
            terms = await current_terms(tx,order['id'])
            if (terms is None or (terms['mode'],terms['address'],terms['recipient_id']) != (
                    body.return_mode,body.return_address,str(order['buyer_id']))):
                raise refuse('job_return_terms_changed',409)
            proof = await evidence(tx, body.evidence_id, operation_id=body.operation_id, kind='unrepaired_handback',
                request_id=body.request_id, request_revision=retained['request_revision'], order_id=order['id'],
                watch_id=watch['id'], watch_revision=watch['revision'], buyer_id=order['buyer_id'],
                organization_id=order['organization_id'], signer_id=order['buyer_id'], recipient_id=order['buyer_id'],
                received_at=body.received_at)
            inserted = await tx.fetchval('''INSERT INTO l24_assessment_handoffs
                (order_id,receipt_id,operation_id,buyer_id,approval_id,approval_revision,received_at,command,attestation)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) ON CONFLICT DO NOTHING RETURNING operation_id''',
                order['id'], physical['receipt_id'], body.operation_id, order['buyer_id'], instruction['instruction_id'],
                instruction['instruction_revision'], body.received_at, body.model_dump_json(), json.dumps(proof | {
                    'from_custodian_id':str(physical['received_by']), 'return_instruction_id':str(instruction['instruction_id']),
                    'return_instruction_revision':instruction['instruction_revision'],
                    'delivery_terms_operation_id':terms['operation_id'],'delivery_terms_revision':terms['source_revision'],
                    'return_mode':terms['mode'],
                }))
            if inserted is None:
                raise refuse('operation_conflict', 409)
            # Physical title returns regardless of a separate exact money duty.
            operator = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE', order['id'])
            if operator is None:
                raise ConnectionError('assessment_fee_responsibility_unavailable')
            await tx.execute('''INSERT INTO l24_assessment_fee_closures(assessment_order_id,fee_minor,recovery_operator_id)
                VALUES($1,$2,$3)''', order['id'], order['total_minor'], operator)
            await tx.execute('''UPDATE l08_orders SET buyer_returned_at=$2,revision=revision+1
                WHERE id=$1 OR id=$3''', order['id'], body.received_at, successor)
            await tx.execute('''UPDATE l08_watches SET status='buyer_owned',source_id=NULL,source_kind=NULL,
                revision=revision+1 WHERE id=$1''', watch['id'])
            await tx.execute('''INSERT INTO l24_buyer_title_returns VALUES($1,$2,$3,$4)
                ON CONFLICT(watch_id) DO UPDATE SET assessment_order_id=EXCLUDED.assessment_order_id,
                buyer_id=EXCLUDED.buyer_id,watch_revision=EXCLUDED.watch_revision''', watch['id'], order['id'],
                             order['buyer_id'], watch['revision'] + 1)
            await audit(tx, order['id'], 'user:' + str(order['buyer_id']), 'assessment-returned',
                        'Buyer confirmed actual controlled return', order['revision'])
            return answer({'operation_id': str(body.operation_id), 'state': 'returned',
                           'fee': fee_view(await current_fee(tx, order['id']))})
    except PermissionError:
        raise refuse('assessment_handback_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('assessment_handback_unavailable', 503) from None
