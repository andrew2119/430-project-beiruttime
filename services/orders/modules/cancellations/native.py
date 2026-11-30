"""Decide cancellations from the locked order without a dispute or a second journal."""

import asyncio
import json
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid5

from asyncpg import LockNotAvailableError
from bt_contracts.orders.journal.v3 import Movement
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module
from fastapi.responses import JSONResponse
from pydantic import Field, StrictInt

from service_app.auction_support_events import record as auction_support
from service_app.cancellation_decisions import return_instruction, return_instruction_id
from service_app.carried_custody import carried_custody
from service_app.custody_receipts import operation as custody_operation
from service_app.job_delivery_terms import current_terms, matching_handback
from service_app.customization_return import current_return as customization_return
from service_app import d24_work_freeze
from service_app.locked_facts import locked_facts
from service_app.movement_sources import policy_producer
from service_app.orders_kernel import audit, decoded, lock_order, lock_watch, record_fact
from service_app.recipients import refund_recipient
from .service import Conflict, Denied, Unavailable

journal = Module(id='L13.journal', root=Path(__file__).resolve().parents[1] / 'journal', routes=(),
                 migrations=(), authorization=None, fixtures={}, hooks={}, workers=())
reserve = journal.load('movements.py:reserve')


def require_buyer(order, actor):
    if (actor.actor.subject_id != order['buyer_id'] or actor.actor.organization_id is not None
            or 'buyer' not in actor.roles):
        raise Denied()


def private(value):
    return JSONResponse(value, headers={'Cache-Control':'no-store'})


def classify(local, attempts, *, transferred, verified_return, resolved_incident, authorized_job, assessment, repair,
             priced_job=False, customization=False):
    if local['money_reconciliation'] or any(state in ('held','pending') for state in attempts):
        return None, 'payment_review'
    if (local['work_held'] or local['dispute_held'] or local['active_release_operation_id'] is not None
            or local['refund_reserved_minor'] or local['refunded_minor'] or not local['commitment_current']):
        return None, 'settlement_review'
    if assessment or (repair and local['payment_operation_id'] is None and not authorized_job):
        return None, 'unrepaired_return_required'
    if local['payment_operation_id'] is None:
        if customization and transferred and not verified_return and not resolved_incident:
            return None, 'return_pending'
        if (not transferred or customization and (verified_return or resolved_incident)) and not authorized_job and all(
                state=='declined' for state in attempts):
            return 'unpaid', None
        return None, 'source_review'
    if not local['paid_held']:
        return None, 'payment_review'
    if transferred and not verified_return and not resolved_incident:
        return None, 'return_pending'
    if authorized_job and not priced_job:
        return None, 'work_review'
    if transferred:
        return ('verified_return' if verified_return else 'resolved_incident'), None
    return 'paid_before_dispatch', None


async def existing(tx, order, command):
    row = await tx.fetchrow('SELECT * FROM l24_d24_requests WHERE order_id=$1', order['id'])
    if row is not None and (row['operation_id'] != command.operation_id or decoded(row['command']) != command.model_dump(mode='json')):
        raise Conflict()
    return row


async def current(tx, order, command, row):
    value = {'schema_version':1,'operation_id':str(command.operation_id),'subject_id':str(command.subject_id),
        'watch_id':str(command.watch_id),'actor_id':str(order['buyer_id']),'organization_id':None,
        'expected_revision':command.expected_revision,'revision':order['revision'],'state':'pending','pending_reason':None,
        'effect':'pause_fulfilment','refundable_minor':0,'completed':False,'next_actor':None,'next_review_at':None}
    item = await tx.fetchrow('SELECT decision,movement_id FROM l24_d24_decisions WHERE order_id=$1', order['id'])
    if item is None:
        operator = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1', order['id'])
        return value | {'pending_reason':await pending_reason(tx,order,command), 'next_actor':str(operator) if operator else None,
                        'next_review_at':(row['opened_at']+timedelta(hours=24)).isoformat()}
    decision = decoded(item['decision'])
    if decision['phase'] in ('unpaid','unrepaired_return'):
        return value | {'state':'accepted','effect':'release_commitment','completed':True,'decision':decision}
    movement = await tx.fetchval('SELECT state FROM l13_money_operations WHERE id=$1', item['movement_id'])
    review = await tx.fetchval('SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', order['id'])
    complete = (item['movement_id'] is None or movement=='confirmed') and not review
    return value | {'state':'accepted','completed':complete,'decision':decision,
                    'refundable_minor':decision['refund_principal_minor']+decision['refund_job_minor'],
                    'pending_reason':None if complete else 'refund_review'}


async def incident_exception(tx, order, local):
    state = local['custody'] or {}
    if state.get('held') or not state.get('incident_revision'):
        return None
    # Require the actual loss/damage incident and the admitted resolution of
    # that exact incident generation, not a task comment or a cleared flag.
    return await tx.fetchval('''SELECT original.operation_id FROM l24_custody_operations original
        JOIN l24_custody_origins o ON o.operation_id=original.operation_id
        JOIN l24_custody_operations resolution ON resolution.order_id=original.order_id
        JOIN l24_custody_origins r ON r.operation_id=resolution.operation_id
        WHERE original.order_id=$1 AND original.request::jsonb->>'action'='incident'
         AND original.request::jsonb->>'reason' IN ('loss','damage')
         AND original.result::jsonb->>'incident_revision'=$2 AND original.result::jsonb->>'held'='true'
         AND resolution.request::jsonb->>'action'='resolve_incident'
         AND resolution.result::jsonb->>'resolved_incident_revision'=$2
         AND original.revision<resolution.revision AND resolution.revision<=$3
        LIMIT 1''', str(order['id']), str(state['incident_revision']), state['revision'])


async def job_return_terms(tx,order):
    if order['order_kind']=='customization_job':
        record = await customization_return(tx,order['id'])
        return record[0]['terms'] if record else None
    return await current_terms(tx,order['id'])


async def inputs(tx, order, command, *, priced_job=False):
    local = await locked_facts(tx, order)
    attempts = await tx.fetch('SELECT state FROM l13_payment_attempts WHERE order_id=$1', order['id'])
    assessment = await tx.fetchval('SELECT 1 FROM l24_maintenance_assessments WHERE order_id=$1', order['id'])
    repair = await tx.fetchval('SELECT 1 FROM l24_assessment_repair_transitions WHERE repair_order_id=$1', order['id'])
    authorized_job = await tx.fetchval('SELECT 1 FROM l21_brand_jobs WHERE order_id=$1', order['id'])
    state = local['custody'] or {}
    actual = await custody_operation(tx,order['id'],state.get('receipt_id'),require_origin=True) or {}
    instruction = await return_instruction(tx,order['id'])
    is_sale = order['order_kind']=='sale'
    recipient = order['seller_id'] if is_sale else order['buyer_id']
    verified_return = (instruction is not None and state.get('state') == actual.get('state') == 'returned' and not state.get('held')
        and state.get('receipt_id') == actual.get('receipt_id') and state.get('revision') == actual.get('revision')
        and actual.get('approved_return_operation_id') == str(instruction['instruction_id'])
        and actual.get('approved_return_revision') == instruction['instruction_revision']
        and instruction['recipient_id'] == recipient and actual.get('to_actor') == str(recipient)
        and actual.get('watch_revision') == local['watch_revision'])
    customization = order['order_kind']=='customization_job'
    custom = await customization_return(tx,order['id']) if customization else None
    if customization and custom is None:
        return local,attempts,None,'source_review',actual,None
    if verified_return and not is_sale:
        terms = custom[0]['terms'] if custom else await current_terms(tx,order['id'])
        verified_return = matching_handback(terms,actual,recipient)
    physical_transfer = (state.get('state') not in (None,'awaiting_prerequisites','prepared') or bool(actual)
                         or custom is not None and custom[1]['kind']=='outside_intake')
    if repair and not physical_transfer:
        origin = await carried_custody(tx,order['id'],local['watch_id'],local['watch_revision'])
        if origin is None:
            return local,attempts,None,'source_review',actual,None
        physical_transfer = True
    transferred = physical_transfer or bool(await tx.fetchval('SELECT 1 FROM l08_intake WHERE order_id=$1',order['id']))
    incident = await incident_exception(tx,order,local)
    phase, reason = classify(local,[entry['state'] for entry in attempts],transferred=transferred,
        verified_return=verified_return,resolved_incident=incident,authorized_job=authorized_job,
        assessment=assessment,repair=repair,priced_job=priced_job,customization=customization)
    return local,attempts,phase,reason,actual,incident


async def pending_reason(tx, order, command):
    _, _, _, reason, _, _ = await inputs(tx, order, command)
    return reason or 'decision_required'


class JobRefundBasis(Contract):
    refundable_labor_minor: StrictInt = Field(ge=0,le=9_007_199_254_740_991)
    unused_returnable_parts_minor: StrictInt = Field(ge=0,le=9_007_199_254_740_991)


async def apply(tx, order, command, app):
    if order.get('buyer_returned_at') is not None:
        handback = await tx.fetchrow('''SELECT h.operation_id FROM l24_assessment_handoffs h
          JOIN l24_unrepaired_returns r ON r.assessment_order_id=h.order_id AND r.instruction_id=h.approval_id
          WHERE h.attestation IS NOT NULL AND (h.order_id=$1 OR (r.repair_order_id=$1
          AND NOT EXISTS(SELECT 1 FROM l13_payment_attempts a WHERE a.order_id=$1 AND a.state<>'declined')
          AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations_active m WHERE m.order_id=$1)))''',order['id'])
        if handback is not None:
            disposition = {'decision_id':str(command.operation_id),'order_id':str(order['id']),
                'order_revision':order['revision'],'rule':'D24','phase':'unrepaired_return','refund_principal_minor':0,
                'refund_job_minor':0,'fees_refunded_minor':0,'return_operation_id':str(handback['operation_id']),
                'incident_id':None}
            await tx.execute('INSERT INTO l24_d24_decisions VALUES($1,$2,$3,$4::jsonb,NULL)',
                command.operation_id,order['id'],order['revision'],json.dumps(disposition))
            return
    local,attempts,phase,reason,actual,incident = await inputs(tx,order,command)
    job_amount = None
    if reason == 'work_review' and order['order_kind']!='sale':
        if not await d24_work_freeze.ready(tx,order['id'],command.operation_id):
            return
        port = getattr(app,'service_job_authority',None)
        if port is None:
            return
        job = await tx.fetchrow('''SELECT j.id,o.receipt FROM l21_brand_jobs j JOIN l21_brand_job_operations o
          ON o.job_id=j.id AND o.operation_id=j.binding->>'operation_id' WHERE j.order_id=$1''',order['id'])
        if job is None or local['allocation'] is None:
            return
        value = JobRefundBasis.model_validate(await port.transport.request_fence(tx,'service-operations',
            '/internal/v1/d24-job-refund-basis-fences',{'order_authority':local,'allocation':local['allocation'],
                'job_id':job['id'],'job_receipt':decoded(job['receipt']),'cancellation_operation_id':command.operation_id,
                'cancellation_scope':{'rule':'D24','order_revision':order['revision'],'return_operation_id':actual.get('receipt_id'),
                                      'return_revision':actual.get('revision'),'incident_id':incident}}))
        job_amount = min(local['money']['price_minor'],value.refundable_labor_minor+value.unused_returnable_parts_minor)
        local,attempts,phase,reason,actual,incident = await inputs(tx,order,command,priced_job=True)
    if phase is None:
        if reason=='return_pending':
            is_sale = order['order_kind']=='sale'
            if is_sale or await job_return_terms(tx,order) is not None:
                await tx.execute('''INSERT INTO l24_d24_return_instructions(order_id,instruction_id,order_revision,recipient_id)
                    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING''',order['id'],return_instruction_id(command.operation_id),
                    order['revision'],order['seller_id'] if is_sale else order['buyer_id'])
        return
    now = await tx.fetchval('SELECT clock_timestamp()')
    is_sale = order['order_kind']=='sale'
    amount = 0 if phase=='unpaid' else local['money']['price_minor'] if job_amount is None else job_amount
    next_revision = order['revision']+1 if phase=='unpaid' else order['revision']
    disposition = {'decision_id':str(command.operation_id),'order_id':str(order['id']),'order_revision':next_revision,
        'rule':'D24','phase':phase,'refund_principal_minor':amount if is_sale else 0,'refund_job_minor':amount if not is_sale else 0,
        'fees_refunded_minor':0,'return_operation_id':actual.get('receipt_id') if phase=='verified_return'
            or (phase=='unpaid' and order['order_kind']=='customization_job' and actual.get('state')=='returned'
                and incident is None) else None,
        'incident_id':incident if phase in ('resolved_incident','unpaid') else None}
    mid = uuid5(NAMESPACE_URL,f'orders/cancellation-refund/{command.operation_id}') if amount else None
    await tx.execute('INSERT INTO l24_d24_decisions VALUES($1,$2,$3,$4::jsonb,$5)',
        command.operation_id,order['id'],next_revision,json.dumps(disposition),mid)
    if phase=='unpaid':
        watch = await lock_watch(tx,order['watch_id'])
        custom = await customization_return(tx,order['id']) if order['order_kind']=='customization_job' else None
        seller_stock = custom is not None and custom[1]['kind']=='seller_base' and actual.get('state')!='returned'
        if seller_stock and incident is not None:
            raise ConnectionError('customization_stock_disposition_unavailable')
        await tx.execute("UPDATE l08_orders SET state='expired_released',revision=$2 WHERE id=$1",order['id'],next_revision)
        await tx.execute("""INSERT INTO l13_unpaid_release_receipts
             (order_id,watch_id,order_revision,released_at,attempt_count,origin) VALUES($1,$2,$3,$4,$5,'cancellation')""",
                         order['id'],watch['id'],next_revision,now,len(attempts))
        # A never-acquired seller base goes back to its original stock, not to buyer title.
        await tx.execute('UPDATE l08_watches SET status=$2,source_id=NULL,source_kind=NULL,revision=revision+1 WHERE id=$1',
                         watch['id'],'available' if is_sale or seller_stock else 'buyer_owned')
        await auction_support(tx,order)
    elif amount:
        attempt = local['payment_operation_id']
        destination = await refund_recipient(tx,SimpleNamespace(subject_id=order['id']),attempt)
        movement = Movement(operation_id=mid,order_id=order['id'],watch_id=order['watch_id'],actor_id=order['buyer_id'],
            organization_id=order['organization_id'],expected_revision=next_revision,quote_id=order['quote_id'],
            quote_revision=local['quote_revision'],source_id=command.operation_id,source_revision=1,kind='refund',
            amount_minor=amount,recipient_id=order['buyer_id'],destination=destination,original_payment_attempt_id=attempt)
        await reserve(tx,movement,getattr(app,'money_policy_reader',None),request_id=command.operation_id.hex,
                      producer=policy_producer(order),require_new=True)
    await audit(tx,order['id'],'user:'+str(order['buyer_id']),'cancellation',phase,next_revision)
    await record_fact(tx,command.operation_id.hex,'cancellation-decided',order['id'],next_revision,
                      {'decision_id':str(command.operation_id),'phase':phase,'automatic_relist':False})


async def cancellation_scope(tx,command,actor):
    order = await lock_order(tx,command.subject_id)
    require_buyer(order,actor)
    if order['watch_id']!=command.watch_id or order['currency']!='USD':
        raise Denied()
    prior = await existing(tx,order,command)
    if prior is None and (order['revision']!=command.expected_revision or order['state']=='paid_out'
            or await tx.fetchval("SELECT 1 FROM l13_money_operations WHERE order_id=$1 AND kind='release' AND state<>'declined'",order['id'])):
        raise Conflict()
    return order,prior


async def retain_request(tx,order,command):
    row = await tx.fetchrow('''INSERT INTO l24_d24_requests(order_id,operation_id,command)
        VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING RETURNING *''',order['id'],command.operation_id,command.model_dump_json())
    if row is None:
        raise Conflict()
    return row


async def finish_request(tx,app,order,command,prior):
    if not await tx.fetchval('SELECT 1 FROM l24_d24_decisions WHERE order_id=$1',order['id']):
        try:
            async with tx.transaction():
                await apply(tx,order,command,app)
        except (PublicError, ConnectionError, TimeoutError, PermissionError):
            # The original admitted request pauses fulfilment even if money cannot advance yet.
            pass
    fresh = await lock_order(tx,order['id'])
    return private(await current(tx,fresh,command,prior))


async def submit(app, command, actor):
    if command.action!='request' or command.organization_id is not None or not command.reason.strip():
        raise Denied()
    try:
        async with asyncio.timeout(4):
            async with unit_of_work(app.pool) as tx:
                order,prior = await cancellation_scope(tx,command,actor)
                if prior is not None:
                    return await finish_request(tx,app,order,command,prior)
                binding = await d24_work_freeze.scope(tx,order,command)
                if binding is None:
                    prior = await retain_request(tx,order,command)
                    return await finish_request(tx,app,order,command,prior)
                # Before any peer has seen a hash, make its exact outcome recoverable.
                await d24_work_freeze.prepare(tx,order,command,binding)
            async with unit_of_work(app.pool) as tx:
                order,prior = await cancellation_scope(tx,command,actor)
                if prior is not None:
                    return await finish_request(tx,app,order,command,prior)
                proof = await d24_work_freeze.acquire(tx,order,command,app)
                if proof is not None:
                    prior = await retain_request(tx,order,command)
                    await d24_work_freeze.recorded(tx,order['id'],command.operation_id,proof)
                    return private(await current(tx,order,command,prior))
            # Scoped retry/conflict and a retained peer supersession never create a native cancellation.
            raise Unavailable()
    except LockNotAvailableError:
        # Including the deferred R53 cutoff check: this runs after the transaction rolled back.
        raise Unavailable() from None
    except PermissionError:
        raise Conflict() from None
    except (ConnectionError, TimeoutError, ValueError):
        raise Unavailable() from None


async def lookup(app, subject_id, operation_id, actor, model):
    try:
        async with asyncio.timeout(3), unit_of_work(app.pool) as tx:
            order = await lock_order(tx,subject_id)
            require_buyer(order,actor)
            row = await tx.fetchrow('SELECT * FROM l24_d24_requests WHERE order_id=$1 AND operation_id=$2',subject_id,operation_id)
            if row is None:
                raise PublicError('operation_unknown','Cancellation not found.',status=404)
            intent = model.model_validate(decoded(row['command']))
            return private(await current(tx,order,intent,row))
    except (ConnectionError, TimeoutError, ValueError):
        raise Unavailable() from None
