"""Obtain a current job release fence under the locked Orders transaction."""

import asyncio
import json
from typing import Annotated
from uuid import UUID, uuid4, uuid5

from bt_contracts.orders.allocation.guarded_v3 import JobBinding
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from pydantic import Field, StrictInt

from .authority_transport import AuthorityTransport, transaction_deadline
from .custody_receipts import operation as original_custody_operation
from .customization_return import current_return as customization_return
from .job_delivery_terms import current_terms, matching_handback
from .orders_kernel import decoded
from .service_work import job_intake
from .source_policy import JobReleasePolicy

Revision = Annotated[StrictInt, Field(ge=1,lt=2**31)]
Digest = Annotated[str, Field(pattern=r'^[a-f0-9]{64}$')]
HANDOFF_NAMESPACE = UUID('dc8d31d5-9b4c-4be9-8a8c-9dad8d972ce4')


class ReviewedWork(Contract):
    order_id: UUID
    job_id: UUID
    organization_id: UUID
    actor_id: UUID
    watch_id: UUID
    quote_id: UUID
    quote_revision: Revision
    policy_revision: Revision
    scope_revision: Revision
    source_revision: Revision
    assignment_revision: Revision
    work_revision: Revision
    quality_operation_id: UUID
    quality_revision: Revision
    custody_receipt_id: UUID
    custody_revision: Revision
    observation_digests: dict[UUID,Digest] = Field(min_length=1,max_length=40)


async def authorize(tx, context, local, transport, *, operation_id=None):
    order_id = local['order_id']
    if local['allocation'] is None or local['payment_operation_id'] is None or not local['commitment_current']:
        raise ConnectionError('job_release_binding_unavailable')
    if local['work_held'] or local['dispute_held'] or (local['custody'] or {}).get('held'):
        raise PermissionError('job_release_held')
    # The preview lease has a one-off identity and no monetary effect. The
    # actual reservation lease is consumed only after confirmed settlement.
    preview = operation_id is None
    operation_id = operation_id or uuid4()
    cached = decoded(await tx.fetchval("SELECT NULLIF(current_setting('orders.job_release_fence', true),'')"))
    key = {'order_id':str(order_id),'actor_id':str(context.actor_id),'operation_id':str(operation_id)}
    if cached:
        if cached['key']!=key:
            raise ConnectionError('job_release_scope_changed')
        return JobReleasePolicy.model_validate(cached['policy'])
    allocation = JobBinding.model_validate(local['allocation'])
    job = await tx.fetchrow('''SELECT j.*,o.receipt FROM l21_brand_jobs j JOIN l21_brand_job_operations o
        ON o.job_id=j.id AND o.operation_id=j.binding->>'operation_id' WHERE j.order_id=$1''',order_id)
    if job is None or (job['watch_id'],job['quote_id'],job['quote_revision']) != (
            local['watch_id'],local['quote_id'],local['quote_revision']):
        raise ConnectionError('job_release_binding_unavailable')
    receipt = decoded(job['receipt'])
    if not isinstance(receipt,dict):
        raise ConnectionError('job_release_binding_unavailable')
    current = local['custody'] or {}
    handback = local['original_receipt'] or {}
    if (receipt.get('state')!='authorized' or receipt.get('job_id')!=str(job['id'])
            or receipt.get('payment_operation_id')!=str(local['payment_operation_id'])
            or (current.get('receipt_id'),current.get('state'))!=(handback.get('receipt_id'),'received')
            or handback.get('state')!='received' or handback.get('watch_revision')!=local['watch_revision']
            or handback.get('quote_id')!=str(local['quote_id']) or handback.get('quote_revision')!=local['quote_revision']
            or handback.get('policy_revision')!=local['policy_revision']
            or current.get('incident_revision')!=handback.get('incident_revision')):
        raise ConnectionError('job_release_handback_unavailable')
    # The signed locked-facts DTO omits private physical proof by design.
    native = await original_custody_operation(tx,order_id,handback['receipt_id'],require_origin=True)
    if local['order_kind']=='service_job':
        terms = await current_terms(tx,order_id)
    else:
        customization = await customization_return(tx,order_id)
        terms = customization[0]['terms'] if customization is not None else None
    if (native is None or any(native.get(key)!=value for key,value in handback.items())
            or not matching_handback(terms,native,local['buyer_id'])):
        raise ConnectionError('job_return_terms_unavailable')
    if (handback.get('to_actor')!=str(local['buyer_id']) or handback.get('custodian')!=str(local['buyer_id'])
            or not handback.get('from_actor') or handback['from_actor']==handback['custodian']):
        raise PermissionError('job_release_handback_denied')
    origin = await job_intake(tx,{'id':order_id,'watch_id':local['watch_id'],'quote_id':local['quote_id'],
                                    'order_kind':local['order_kind']},after_handback=True)
    if origin is None or origin.get('receipt_source_id') is None or not origin.get('revision'):
        raise ConnectionError('job_release_intake_unavailable')
    submitted = {'order_id':order_id,'organization_id':local['organization_id'],'job_id':job['id'],'actor_id':context.actor_id}
    work = ReviewedWork.model_validate(await transport.request_json('service-operations','GET',
        '/internal/v1/service-job-release-bindings',params={k:str(v) for k,v in submitted.items()}))
    compared = submitted | {'watch_id':local['watch_id'],'quote_id':local['quote_id'],'quote_revision':local['quote_revision'],
        'policy_revision':local['policy_revision'],'scope_revision':receipt['expected_revision'],
        'source_revision':allocation.assessment_revision if allocation.order_kind=='service_job' else job['source_revision'],
        'custody_receipt_id':UUID(origin['receipt_source_id']),
        'custody_revision':origin['revision']}
    if (any(getattr(work,name)!=value for name,value in compared.items())
            or set(work.observation_digests)!=set(allocation.accepted_line_ids)):
        raise PermissionError('job_release_review_binding_changed')
    proof = await transport.request_fence(tx,'service-operations','/internal/v1/service-job-release-fences',
        work.model_dump() | {'allocation':allocation,'release_operation_id':operation_id,'actor_id':context.actor_id},receipt=True)
    policy = JobReleasePolicy.model_validate(proof.result)
    if (policy.responsible_operator_id!=context.actor_id or policy.responsibility_revision!=work.assignment_revision
            or policy.work_held or not all((policy.quality_current,policy.quality_pass,policy.quality_actual_tests,
                                          policy.quality_fit_checked,policy.quality_returned_parts_checked))
            or len({policy.assessor_id,policy.approver_id,policy.quality_reviewer_id})!=3
            or proof.held_until<=await transaction_deadline(tx)):
        raise PermissionError('job_release_policy_changed')
    await tx.execute('''INSERT INTO l24_job_release_fence_receipts(order_id,organization_id,job_id,release_operation_id,
        binding_hash,held_until,preview) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING''',order_id,work.organization_id,
        work.job_id,operation_id,proof.binding_hash,proof.held_until,preview)
    await tx.execute("SELECT set_config('orders.job_release_fence',$1,true)",
                     json.dumps({'key':key,'policy':policy.model_dump(mode='json')}))
    return policy


async def retain_physical_fence(tx, *, order_id, organization_id, job_id, operation_id, proof):
    source_operation = uuid5(HANDOFF_NAMESPACE,str(UUID(operation_id)))
    if proof.held_until<=await transaction_deadline(tx):
        raise ConnectionError('job_handoff_fence_short')
    await tx.execute('''INSERT INTO l24_job_release_fence_receipts(order_id,organization_id,job_id,release_operation_id,
        binding_hash,held_until,preview,physical_operation_id) VALUES($1,$2,$3,$4,$5,$6,false,$7)''',
        order_id,organization_id,job_id,source_operation,proof.binding_hash,proof.held_until,operation_id)


async def acknowledge_one(pool,transport,order_id=None):
    if transport is None:
        return
    async with unit_of_work(pool) as tx:
        row = await tx.fetchrow('''SELECT r.* FROM l24_job_release_fence_receipts r
          WHERE r.acknowledged_at IS NULL AND r.retry_at<=clock_timestamp()
            AND r.held_until+interval '1 minute'>clock_timestamp()
            AND ($1::uuid IS NULL OR r.order_id=$1) AND (r.preview OR (r.physical_operation_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM l24_custody_operations c JOIN l24_custody_origins origin USING(operation_id)
                WHERE c.order_id=r.order_id::text AND c.operation_id=r.physical_operation_id
                  AND c.request::jsonb->>'action'='buyer_receipt' AND c.result::jsonb->>'state'='received'
                  AND c.result::jsonb->>'receipt_id'=c.operation_id)) OR (r.physical_operation_id IS NULL AND EXISTS (
                SELECT 1 FROM l13_money_operations m JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
                WHERE m.id=r.release_operation_id AND m.order_id=r.order_id AND m.kind='release' AND m.state='confirmed'
                  AND p.posted_at>=r.retained_at AND p.posted_at<r.held_until
                  AND p.currency='USD' AND p.total_minor=m.amount_minor)))
          ORDER BY r.held_until DESC LIMIT 1 FOR UPDATE OF r SKIP LOCKED''',order_id)
        if row is None:
            return
        payload = {key:str(row[key]) for key in ('organization_id','job_id','release_operation_id','binding_hash')}
        await tx.execute("UPDATE l24_job_release_fence_receipts SET retry_at=clock_timestamp()+interval '1 second' WHERE binding_hash=$1",
                         row['binding_hash'])
        try:
            response = await transport.request_json('service-operations','POST',
                '/internal/v1/service-job-release-fences/consumed',binding=payload)
            if not isinstance(response,dict) or set(response)!={'acknowledged'} or response['acknowledged'] is not True:
                return
        except (ConnectionError,PermissionError,TimeoutError):
            return
        await tx.execute('UPDATE l24_job_release_fence_receipts SET acknowledged_at=clock_timestamp() WHERE binding_hash=$1',
                         row['binding_hash'])


async def relay(app,stop):
    transport = AuthorityTransport()
    try:
        while not stop.is_set():
            await acknowledge_one(app.state.pool,transport)
            try:
                await asyncio.wait_for(stop.wait(),timeout=.25)
            except TimeoutError:
                pass
    finally:
        await transport.close()
