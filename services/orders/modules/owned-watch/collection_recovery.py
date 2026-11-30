"""Resolve the original failed-inspection collection without reissuing it."""

import asyncio
import json
from datetime import timedelta
from hashlib import sha256
from uuid import UUID

from bt_bulkheads import Unavailable
from bt_contracts.orders.journal.v3 import Movement, MovementResult
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt

from service_app.authority_transport import transaction_deadline
from service_app.custody_receipts import retained_receipt
from service_app.orders_dependencies import principal, service
from service_app.orders_kernel import decoded, lock_order
from service_app.request_body import command_body
from .native import refuse

router = APIRouter()


class Recovery(Contract):
    reconciliation_id: UUID
    order_id: UUID
    operation_id: UUID
    reason: str = Field(min_length=3,max_length=2000)


class Receipt(Contract):
    binding_hash: str
    held_until: AwareDatetime
    result: dict


class Disposition(Contract):
    operation_id: UUID
    order_id: UUID
    collection_operation_id: UUID
    reason: str = Field(min_length=3,max_length=2000,pattern=r'\S')


class ReturnReceipt(Contract):
    operation_id: UUID
    revision: StrictInt = Field(ge=1)
    recipient: UUID
    collection_operation_id: UUID
    collection_revision: StrictInt = Field(ge=1)
    inspection_revision: StrictInt = Field(ge=1)
    custody_receipt_id: str = Field(min_length=1,max_length=100)


def private(value):
    return JSONResponse(value,headers={'Cache-Control':'no-store'})


async def collection(tx, order, operation_id):
    if order['order_kind']!='sale' or order['organization_id'] is not None or order['currency']!='USD':
        raise PermissionError('private_sale_required')
    row = await tx.fetchrow('''SELECT m.*,q.snapshot,q.quote_revision,w.revision AS watch_revision,
        EXISTS(SELECT 1 FROM l13_journal_postings p JOIN l13_movement_origins o ON o.operation_id=m.id
                AND o.operation_revision=m.revision WHERE p.movement_id=m.id AND p.order_id=m.order_id
                AND p.currency='USD' AND p.total_minor=m.amount_minor) AS posted,
        EXISTS(SELECT 1 FROM l13_money_reconciliations_active r WHERE r.order_id=m.order_id) AS review
        FROM l13_money_operations m JOIN l13_order_quotes q ON q.order_id=m.order_id AND q.seller_type='private'
        JOIN l08_orders bound ON bound.id=m.order_id JOIN l08_watches w ON w.id=bound.watch_id
        WHERE m.id=$1 AND m.order_id=$2 AND m.kind='failed_authentication' ''' ,
        operation_id,order['id'])
    if row is None:
        raise refuse('collection_unknown',404)
    value = Movement.model_validate(decoded(row['request']))
    money = decoded(row['snapshot'])
    if (value.method is None or (value.order_id,value.watch_id,value.quote_id,value.quote_revision,value.recipient_id,
            value.method.payer_id,value.method.organization_id) != (order['id'],order['watch_id'],order['quote_id'],
            row['quote_revision'],order['seller_id'],order['seller_id'],None)
            or type(money.get('return_fee_minor')) is not int or type(money.get('seller_commission_minor')) is not int
            or value.amount_minor != money['return_fee_minor']+money['seller_commission_minor']):
        raise PermissionError('collection_binding_changed')
    return row,value


def state(row):
    if row['review']:
        return 'investigation'
    if row['state']=='confirmed':
        return 'confirmed' if row['posted'] else 'investigation'
    return row['state']


@router.post('/v1/private-inspection-collections/recover')
async def recover(request: Request, actor=Depends(principal), idempotency_key: str=Header(default='')):
    query = await command_body(request,Recovery)
    if idempotency_key != str(query.reconciliation_id) or not query.reason.strip():
        raise refuse('collection_recovery_invalid',422)
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx,query.order_id)
            operator = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE',order['id'])
            if actor.actor.organization_id is not None or actor.actor.subject_id!=operator or operator is None:
                raise PermissionError('collection_recovery_denied')
            row,movement = await collection(tx,order,query.operation_id)
            port = getattr(request.app.state,'inspection_assignment',None)
            if port is None:
                raise ConnectionError('collection_recovery_unavailable')
            cutoff = await transaction_deadline(tx)+timedelta(seconds=1)
            bound = {'reconciliation_id':str(query.reconciliation_id),'actor_id':str(operator),
                     'session_id':actor.actor.session_id,'movement':movement.model_dump(mode='json'),
                     'reason':query.reason,'hold_until':cutoff.isoformat()}
            raw = json.dumps(bound,separators=(',',':'),sort_keys=True).encode()
            transport = port.transport
            response = await transport.client('trust').request('POST','/internal/v1/private-inspection-collection-reconciliation',
                content=raw,headers=transport.headers('trust')|{'Content-Type':'application/json'})
            if isinstance(response,Unavailable):
                raise ConnectionError('collection_recovery_unavailable')
            if response.status_code==403:
                raise PermissionError('collection_recovery_denied')
            if response.status_code==409:
                raise refuse('collection_recovery_conflict',409)
            if response.status_code!=200:
                raise ConnectionError('collection_recovery_unavailable')
            proof = Receipt.model_validate_json(response.content)
            if (proof.binding_hash != sha256(raw).hexdigest() or proof.held_until<cutoff
                    or proof.result != {'operation_id':str(movement.operation_id),'actor_id':str(operator),'lookup_only':True}
                    or await tx.fetchval('SELECT clock_timestamp()')>=cutoff):
                raise ConnectionError('collection_recovery_unconfirmed')
            return private({'reconciliation_id':str(query.reconciliation_id),'order_id':str(order['id']),
                            'collection_operation_id':str(movement.operation_id),'collection_revision':row['revision'],
                            'state':state(row),'lookup_only':True})
    except PermissionError:
        raise refuse('collection_recovery_denied',403) from None
    except (ConnectionError,TimeoutError,ValueError):
        raise refuse('collection_recovery_unavailable',503) from None


@router.post('/v1/private-inspection-return-dispositions')
async def issue_return(request: Request, actor=Depends(principal), idempotency_key: str=Header(default='')):
    query = await command_body(request,Disposition)
    if idempotency_key!=str(query.operation_id):
        raise refuse('operation_key_mismatch',422)
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx,query.order_id)
            operator = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE',order['id'])
            if operator is None or actor.actor.organization_id is not None or actor.actor.subject_id!=operator:
                raise PermissionError('inspection_return_denied')
            row,movement = await collection(tx,order,query.collection_operation_id)
            if state(row)!='confirmed':
                raise refuse('inspection_collection_required',409)
            prior = await tx.fetchrow('SELECT command,receipt FROM l24_inspection_return_dispositions WHERE order_id=$1',order['id'])
            original = query.model_dump(mode='json') | {'actor_id':str(operator)}
            if prior is not None and decoded(prior['command'])!=original:
                raise refuse('operation_conflict',409)
            current = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1',str(order['id']))) or {}
            expert = current.get('expert_receipt_id')
            if not expert or (prior is None and (current.get('state') not in ('expert_received','return_held')
                                                       or current.get('watch_revision')!=row['watch_revision'])):
                raise refuse('inspection_custody_changed',409)
            port = getattr(request.app.state,'inspection_assignment',None)
            if port is None:
                raise ConnectionError('inspection_return_unavailable')
            cutoff = await transaction_deadline(tx)+timedelta(seconds=1)
            confirmation = MovementResult(operation_id=movement.operation_id,order_id=order['id'],state='confirmed',
                revision=row['revision'],amount_minor=row['amount_minor'],journal_group_id=movement.operation_id,
                next_actor=row['next_actor'],next_review_at=row['next_review_at'],recognized_fee_minor=row['recognized_fee_minor'])
            bound = {'operation_id':str(query.operation_id),'actor_id':str(operator),'session_id':actor.actor.session_id,
                     'reason':query.reason,'movement':movement.model_dump(mode='json'),'confirmation':confirmation.model_dump(mode='json'),
                     'custody_receipt_id':expert,'inspection_revision':movement.source_revision,'hold_until':cutoff.isoformat()}
            raw = json.dumps(bound,separators=(',',':'),sort_keys=True).encode()
            transport = port.transport
            response = await transport.client('trust').request('POST','/internal/v1/private-inspection-return-dispositions',
                content=raw,headers=transport.headers('trust')|{'Content-Type':'application/json'})
            if isinstance(response,Unavailable):
                raise ConnectionError('inspection_return_unavailable')
            if response.status_code==403:
                raise PermissionError('inspection_return_denied')
            if response.status_code==409:
                raise refuse('inspection_return_conflict',409)
            if response.status_code!=200:
                raise ConnectionError('inspection_return_unavailable')
            proof = Receipt.model_validate_json(response.content)
            result = ReturnReceipt.model_validate(proof.result)
            if (proof.binding_hash!=sha256(raw).hexdigest() or proof.held_until<cutoff
                    or await tx.fetchval('SELECT clock_timestamp()')>=cutoff
                    or (result.operation_id,result.recipient,result.collection_operation_id,result.collection_revision,
                        result.inspection_revision,result.custody_receipt_id)!=(query.operation_id,order['seller_id'],
                        movement.operation_id,row['revision'],movement.source_revision,expert)
                    or prior is not None and decoded(prior['receipt'])!=result.model_dump(mode='json')):
                raise ConnectionError('inspection_return_unconfirmed')
            if prior is None:
                await tx.execute('INSERT INTO l24_inspection_return_dispositions VALUES($1,$2,$3,$4::jsonb,$5::jsonb)',
                                 order['id'],query.operation_id,movement.operation_id,json.dumps(original),result.model_dump_json())
            return private(result.model_dump(mode='json'))
    except PermissionError:
        raise refuse('inspection_return_denied',403) from None
    except (ConnectionError,TimeoutError,ValueError,KeyError):
        raise refuse('inspection_return_unavailable',503) from None


@router.get('/internal/v1/private-inspection-returns/{order_id}')
async def return_status(order_id: UUID, operation_id: UUID, watch_id: UUID, request: Request):
    service(request,'trust')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx,order_id)
            if order['watch_id']!=watch_id:
                raise PermissionError('collection_recovery_denied')
            row,movement = await collection(tx,order,operation_id)
            recorded = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1',str(order_id)))
            actual = await retained_receipt(tx,order_id,watch_id,recorded,require_origin=True)
            instruction = decoded(await tx.fetchval('''SELECT receipt FROM l24_inspection_return_dispositions
                WHERE order_id=$1 AND collection_operation_id=$2''',order_id,operation_id))
            actual_return = (instruction is not None and actual is not None and recorded.get('state') == actual.get('state') == 'returned'
                and not recorded.get('held') and recorded.get('receipt_id')==actual.get('receipt_id')
                and actual.get('quote_id')==str(movement.quote_id) and actual.get('quote_revision')==movement.quote_revision
                and actual.get('watch_revision')==row['watch_revision'] and actual.get('to_actor')==str(order['seller_id'])
                and actual.get('collection_operation_id')==str(operation_id) and state(row)=='confirmed'
                and (actual.get('approved_return_operation_id'),actual.get('approved_return_revision'),
                    actual.get('collection_revision'),actual.get('expert_receipt_id')) == (instruction['operation_id'],
                    instruction['revision'],instruction['collection_revision'],instruction['custody_receipt_id']))
            return private({'order_id':str(order_id),'watch_id':str(watch_id),'seller_id':str(order['seller_id']),
                'collection_operation_id':str(operation_id),'collection_revision':row['revision'],'collection_state':state(row),
                'return_receipt_id':actual['receipt_id'] if actual_return else None,
                'return_receipt_revision':actual['revision'] if actual_return else None,
                'instruction_operation_id':actual.get('return_approval_operation_id') or actual.get('approved_return_operation_id') if actual_return else None,
                'instruction_revision':actual.get('return_approval_revision') or actual.get('approved_return_revision') if actual_return else None,
                'state':'returned' if actual_return else 'return_pending'})
    except PermissionError:
        raise refuse('collection_recovery_denied',403) from None
    except (ConnectionError,TimeoutError,ValueError):
        raise refuse('collection_recovery_unavailable',503) from None
