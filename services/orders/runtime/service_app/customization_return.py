"""Bind buyer-accepted C09 terms and the native physical origin to one allocation."""

from typing import Annotated, Literal
from uuid import UUID

from bt_contracts.orders.allocation.guarded_v3 import JobBinding
from bt_contracts_core.models import Contract
from pydantic import AwareDatetime, Field, StrictInt, StringConstraints, TypeAdapter, field_validator

from .custody_receipts import operation
from .job_delivery_terms import JobReturnTerms, matching_handback
from .orders_kernel import decoded
from .seller_base import seller_base


class Acceptance(Contract):
    operation_key: str = Field(min_length=1,max_length=100,pattern=r'^[A-Za-z0-9_.:-]+$')
    order_id: UUID
    request_id: UUID
    request_revision: StrictInt = Field(ge=1)
    buyer_id: UUID
    organization_id: UUID
    watch_id: UUID
    input_watch_revision: StrictInt = Field(ge=1)
    quote_id: UUID
    quote_revision: StrictInt = Field(ge=1)
    policy_revision: StrictInt = Field(ge=1)
    terms: JobReturnTerms


Revision = Annotated[StrictInt,Field(ge=1)]


class CollectionSite(Contract):
    organization_id: UUID
    request_id: UUID
    request_revision: Revision
    site_id: UUID
    site_revision: Revision
    address: str = Field(min_length=3,max_length=1000)


async def collection_site(tx,transport,accepted):
    if transport is None:
        raise ConnectionError('customization_collection_site_unavailable')
    scope = {k:getattr(accepted,k) for k in ('organization_id','request_id','request_revision')}
    raw = await transport.request_fence(tx,'catalog','/internal/v1/customization-collection-site-fences',scope)
    site = CollectionSite.model_validate(raw)
    if site.model_dump(include=set(scope))!=scope or site.address!=accepted.terms.address:
        raise PermissionError('customization_collection_site_changed')
    return site.model_dump(mode='json')


class PhysicalCondition(Contract):
    condition: Annotated[str,StringConstraints(strip_whitespace=True,min_length=1,max_length=1000)]
    accessories: list[Annotated[str,StringConstraints(strip_whitespace=True,min_length=1,max_length=100)]] = Field(max_length=50)

    @field_validator('accessories')
    @classmethod
    def unique(cls, value):
        if len(set(value))!=len(value):
            raise ValueError('duplicate_accessory')
        return value


class SellerBaseObservation(PhysicalCondition):
    custodian_id: UUID


class OutsideIntake(PhysicalCondition):
    kind: Literal['outside_intake']
    receipt_id: UUID
    receipt_revision: Revision
    custodian_id: UUID
    received_at: AwareDatetime
    confirmation_revision: Revision


class PlatformTransfer(PhysicalCondition):
    kind: Literal['platform_transfer']
    operation_id: UUID
    sale_order_id: UUID
    receipt_id: str = Field(min_length=1,max_length=100)
    source_revision: Revision
    custodian_id: UUID


class SellerBase(PhysicalCondition):
    kind: Literal['seller_base']
    operation_id: UUID
    source_revision: Revision
    custodian_id: UUID


ANCHOR = TypeAdapter(Annotated[OutsideIntake | PlatformTransfer | SellerBase,Field(discriminator='kind')])


def scope(binding):
    return {key: getattr(binding,key) for key in ('operation_key','order_id','request_id','request_revision',
        'buyer_id','organization_id','watch_id','quote_id','quote_revision','policy_revision')} | {
            'input_watch_revision':binding.expected_revision}


async def acceptance_for(tx,binding,transport=None):
    await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        f'customization-terms:{binding.buyer_id}:{binding.operation_key}')
    row = await tx.fetchrow('''SELECT command,collection_site FROM l24_customization_return_acceptances
        WHERE buyer_id=$1 AND operation_key=$2''',binding.buyer_id,binding.operation_key)
    if row is None:
        return None
    accepted = Acceptance.model_validate(decoded(row['command']))
    if accepted.model_dump(exclude={'terms'})!=scope(binding) or accepted.terms.recipient_id!=binding.buyer_id:
        raise PermissionError('customization_return_terms_changed')
    if accepted.terms.mode=='collect' and await collection_site(tx,transport,accepted)!=decoded(row['collection_site']):
        raise PermissionError('customization_collection_site_changed')
    return accepted


async def anchor_for(tx,binding,watch,purchase_id):
    try:
        return await _verified_anchor(tx,binding,watch,purchase_id)
    except (ValueError,TypeError,AttributeError,KeyError):
        raise ConnectionError('customization_physical_origin_unavailable') from None


async def _verified_anchor(tx,binding,watch,purchase_id):
    outside = await tx.fetchrow('''SELECT i.receipt_id,i.receipt_revision,i.received_by,i.received_at,c.confirmation_revision,
        e.evidence->'physical_condition' AS observed
        FROM l24_customization_confirmed_orders c JOIN l24_customization_intake_receipts i ON i.receipt_id=c.receipt_id
        JOIN l24_service_watch_evidence e ON e.evidence_id=i.proof_id AND e.operation_id=i.receipt_id AND e.signer_id=i.received_by
          AND (e.evidence->>'received_at')::timestamptz=i.received_at
          AND e.evidence @> jsonb_build_object('kind','outside_intake','watch_id',i.watch_id,'watch_revision',i.watch_revision,
            'request_id',i.request_id,'request_revision',i.request_revision,'organization_id',i.brand_id,'buyer_id',i.buyer_id,
            'order_id',NULL,'operation_id',i.receipt_id,'signer_id',i.received_by,'recipient_id',i.received_by)
        WHERE c.order_id=$1 AND (i.request_id,i.request_revision,i.watch_id,i.watch_revision,i.buyer_id,i.brand_id)
            =($2,$3,$4,$5,$6,$7)''',binding.order_id,binding.request_id,binding.request_revision,binding.watch_id,
        binding.expected_revision,binding.buyer_id,binding.organization_id)
    if outside:
        return OutsideIntake(kind='outside_intake',receipt_id=outside['receipt_id'],receipt_revision=outside['receipt_revision'],
            custodian_id=outside['received_by'],received_at=outside['received_at'],
            confirmation_revision=outside['confirmation_revision'],
            **PhysicalCondition.model_validate(decoded(outside['observed'])).model_dump()).model_dump(mode='json')
    if purchase_id is not None:
        purchase = await tx.fetchrow('''SELECT operation_id,receipt_id,source_revision FROM l24_owned_watch_operations
            WHERE sale_order_id=$1 AND (request_id,request_revision,watch_id,watch_revision,buyer_id)=($2,$3,$4,$5,$6)
              AND command->>'brand_id'=$7 AND catalog_ack IS NOT NULL AND NOT rejected
            ORDER BY source_revision DESC LIMIT 1''',purchase_id,binding.request_id,binding.request_revision,
            binding.watch_id,binding.expected_revision,binding.buyer_id,str(binding.organization_id))
        if purchase:
            exact = await operation(tx,purchase_id,purchase['receipt_id'],require_origin=True)
            if (not exact or exact.get('state')!='received' or exact.get('held') is not False
                    or (exact.get('receipt_id'),exact.get('watch_id'),exact.get('custodian'),exact.get('to_actor')) != (
                    purchase['receipt_id'],str(binding.watch_id),str(binding.buyer_id),str(binding.buyer_id))):
                raise ConnectionError('customization_original_purchase_receipt_unavailable')
            physical = exact.get('proof') or {}
            return PlatformTransfer(kind='platform_transfer',operation_id=purchase['operation_id'],sale_order_id=purchase_id,
                receipt_id=purchase['receipt_id'],source_revision=purchase['source_revision'],custodian_id=exact['custodian'],
                condition=physical.get('condition'),accessories=physical.get('accessories')).model_dump(mode='json')
    base = await seller_base(tx,binding,watch)
    if base:
        observed = SellerBaseObservation.model_validate(decoded(base['request']).get('physical_condition'))
        if observed.custodian_id!=base['seller_actor_id']:
            raise ConnectionError('customization_seller_origin_unavailable')
        return SellerBase(kind='seller_base',operation_id=base['operation_id'],source_revision=base['source_revision'],
            **observed.model_dump()).model_dump(mode='json')
    return None


async def retain(tx,binding,accepted,anchor):
    if accepted is None:
        raise ConnectionError('customization_return_terms_unavailable')
    if anchor is None:
        raise ConnectionError('customization_custody_anchor_unavailable')
    immutable = ANCHOR.validate_python(anchor)
    await tx.execute('''INSERT INTO l24_customization_return_terms VALUES($1,$2,$3,1,$4,$5::jsonb)''',
        binding.order_id,binding.buyer_id,binding.operation_key,binding.expected_revision+1,immutable.model_dump_json())


async def retained_terms(tx,order_id,*,require_current):
    row = await tx.fetchrow('''SELECT t.*,accepted.command,accepted.collection_site,b.binding,w.revision AS current_watch_revision,w.source_id,w.status,
        o.watch_id,o.organization_id,o.quote_id
        FROM l24_customization_return_terms t JOIN l24_customization_return_acceptances accepted
          ON accepted.buyer_id=t.buyer_id AND accepted.operation_key=t.operation_key
        JOIN l13_job_bindings b ON b.order_id=t.order_id
        JOIN l08_orders o ON o.id=t.order_id AND o.order_kind='customization_job' AND o.buyer_id=t.buyer_id
        JOIN l08_watches w ON w.id=o.watch_id
        WHERE t.order_id=$1''',order_id)
    if row is None:
        return None
    accepted = Acceptance.model_validate(decoded(row['command']))
    allocation = JobBinding.model_validate(decoded(row['binding']))
    if (accepted.model_dump(exclude={'terms'})!=scope(allocation) or accepted.terms.recipient_id!=allocation.buyer_id
            or accepted.order_id!=order_id or row['execution_watch_revision']!=allocation.expected_revision+1
            or (accepted.watch_id,accepted.organization_id,accepted.quote_id)!=(row['watch_id'],row['organization_id'],row['quote_id'])
            or require_current and (row['current_watch_revision'],row['source_id'],row['status']) != (
                row['execution_watch_revision'],order_id,'reserved')):
        raise ConnectionError('customization_return_generation_changed')
    site = decoded(row['collection_site'])
    if accepted.terms.mode=='collect':
        valid = CollectionSite.model_validate(site)
        if (valid.organization_id,valid.request_id,valid.request_revision,valid.address) != (
                accepted.organization_id,accepted.request_id,accepted.request_revision,accepted.terms.address):
            raise ConnectionError('customization_collection_site_changed')
    elif site is not None:
        raise ConnectionError('customization_collection_site_changed')
    return (accepted.model_dump(mode='json') | {'schema_version':1,'source_revision':row['source_revision'],
             'execution_watch_revision':row['execution_watch_revision'],'collection_site':site},
            ANCHOR.validate_python(decoded(row['anchor'])).model_dump(mode='json'))


async def current_return(tx,order_id):
    return await retained_terms(tx,order_id,require_current=True)


async def expiry_watch_status(tx,order_id):
    # Even a legacy or temporarily unreadable terms row cannot erase actual custody.
    transferred = await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l24_customization_confirmed_orders WHERE order_id=$1)
        OR EXISTS(SELECT 1 FROM l24_custody_records WHERE order_id=$2 AND (
           body::jsonb->>'state' NOT IN ('awaiting_prerequisites','prepared') OR body::jsonb->>'receipt_id' IS NOT NULL))''',
        order_id,str(order_id))
    if transferred:
        return None
    try:
        bound = await current_return(tx,order_id)
    except (ConnectionError,ValueError,KeyError):
        return None
    if bound is None:
        return None
    return {'platform_transfer':'buyer_owned','seller_base':'available'}.get(bound[1]['kind'])


async def closed_return(tx,order_id,operation_id,actor_id):
    # Only a proven closing D24 decision can select the historical terms path.
    row = await tx.fetchrow('''SELECT o.buyer_id,i.instruction_id,i.instruction_revision,i.recipient_id
        FROM l08_orders o JOIN l24_d24_decisions d ON d.order_id=o.id
        JOIN l24_d24_return_instructions i ON i.order_id=o.id
        JOIN l24_custody_origins proof ON proof.operation_id=$2
        WHERE o.id=$1 AND o.order_kind='customization_job'
          AND d.decision->>'phase' IN ('unpaid','verified_return')
          AND d.decision->>'return_operation_id'=$2 FOR UPDATE OF o''',order_id,operation_id)
    if row is None:
        return None
    if str(row['buyer_id'])!=actor_id or str(row['recipient_id'])!=actor_id:
        raise PermissionError('customization_return_history_denied')
    bound = await retained_terms(tx,order_id,require_current=False)
    if bound is None:
        raise ConnectionError('customization_return_history_unavailable')
    return bound[0],row


def exact_history(terms, instruction, original, result, actor_id):
    return ((result.get('approved_return_operation_id'),result.get('approved_return_revision'),result.get('watch_revision'),
             result.get('receipt_id'),result.get('watch_id')) == (str(instruction['instruction_id']),
             instruction['instruction_revision'],terms['execution_watch_revision'],original['operation_id'],terms['watch_id'])
            and matching_handback(terms['terms'],result,actor_id))
