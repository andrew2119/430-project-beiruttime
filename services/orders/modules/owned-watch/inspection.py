"""Orders-owned payment and expert-handoff facts for Trust inspection."""

import asyncio
import hashlib
from datetime import timedelta
from typing import Literal
from uuid import UUID

from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt, TypeAdapter, ValidationError

from service_app.authority_transport import transaction_deadline
from service_app.source_policy import Qualification
from service_app.sale_delivery_terms import resolve as sale_delivery_terms
from service_app.locked_facts import locked_facts
from service_app.orders_dependencies import service
from service_app.orders_kernel import decoded, lock_order
from service_app.request_body import command_body
from service_app.saved_seller_method import saved_method
from service_app.sale_qualification import identity_permission
from .native import retain_watch_fence

router = APIRouter()


class AuthorityQuery(Contract):
    schema_version: Literal['private-inspection.authority.v1']
    subject_id: UUID
    actor_id: UUID
    organization_id: UUID
    session_id: str = Field(min_length=1, max_length=100)
    hold_until: AwareDatetime


class ReceiptClaim(Contract):
    watch_id: UUID
    recipient: UUID
    received_at: AwareDatetime
    source: Literal['buyer_acknowledgement', 'approved_proof']


class Handoff(Contract):
    action: Literal['expert_receipt', 'buyer_receipt', 'return_receipt']
    operation_id: str = Field(min_length=1, max_length=100, pattern=r'^[A-Za-z0-9_-]+$')
    expected_revision: StrictInt = Field(ge=0)
    source_revision: StrictInt = Field(ge=1)
    watch_revision: StrictInt = Field(ge=1)
    quote_id: UUID
    quote_revision: StrictInt = Field(ge=1)
    policy_revision: StrictInt = Field(ge=1)
    proof_digest: str = Field(pattern=r'^[a-f0-9]{64}$')
    receipt_claim: ReceiptClaim


class SaleAccess(Contract):
    schema_version: Literal[1] = 1
    order_id: UUID
    actor_id: UUID
    organization_id: UUID | None
    session_id: str = Field(min_length=1, max_length=200)
    purpose: Literal['attest', 'review']
    handoff: Handoff
    hold_until: AwareDatetime


def refuse(code, status):
    return PublicError(code, 'Current inspection authority is required.', status=status)


async def bind_expert(request, tx, query, order):
    ports = getattr(request.app.state, 'inspection_assignment', None)
    if ports is None:
        raise ConnectionError('inspection_assignment_unavailable')
    binding = {'query': query, 'order_authority': order}
    if ports.implementation is None:
        cutoff = max(query.hold_until, await transaction_deadline(tx) + timedelta(seconds=1))
        private_sale = order['seller_kind'] == 'private'
        if not private_sale and query.organization_id != order['organization_id']:
            raise PermissionError('sale_scope_denied')
        await identity_permission(ports, tx, query.actor_id, query.organization_id, query.session_id,
                                  'custody.expert.receive' if private_sale else 'orders.read', cutoff)
        binding |= {'permitted': True, 'qualified_through': cutoff}
        if private_sale:
            roles = await ports.read('private_inspection_roles', dict, tx, binding=binding)
            try:
                duty = UUID(roles['responsible_operator_id'])
                if (UUID(roles['expert_id']), UUID(roles['organization_id'])) != (query.actor_id, query.organization_id):
                    raise PermissionError('inspection_assignment_denied')
            except (KeyError, ValueError, TypeError):
                raise ConnectionError('inspection_assignment_unavailable') from None
            if duty in (order['buyer_id'], order['seller_id'], query.actor_id):
                raise PermissionError('inspection_duty_not_independent')
            operator = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE',
                                         query.subject_id)
            if operator != duty:
                raise PermissionError('inspection_duty_changed')
            await identity_permission(ports, tx, duty, None, None, 'custody.proof.approve', cutoff)
            binding['current_duty_operator_id'] = duty
    attestation = await ports.read('private_inspection_assignment', dict, tx, query, order, binding=binding)
    try:
        expiry = TypeAdapter(AwareDatetime).validate_python(attestation['held_until'])
        if not query.hold_until <= expiry:
            raise ValueError('inspection_fence_short')
    except (KeyError, ValueError, TypeError):
        raise ConnectionError('inspection_assignment_unavailable') from None
    if attestation.get('authorized') is not True:
        raise PermissionError('inspection_assignment_denied')
    return attestation


def private_source(order, authority, query, now, saved):
    current = order['custody'] or {}
    original = order['original_expert_receipt'] or {}
    if (not order['paid_held'] or not order['commitment_current'] or order['dispute_held']
            or current.get('held') or not original or current.get('state') != 'expert_received'
            or current.get('custodian') != str(query.actor_id)
            or original.get('receipt_id') != current.get('expert_receipt_id')
            or original.get('to_actor') != str(query.actor_id)
            or original.get('watch_revision') != order['watch_revision']
            or original.get('quote_revision') != order['quote_revision']
            or authority.get('expert_independent') is not True
            or query.actor_id in (order['buyer_id'], order['seller_id'])):
        raise refuse('inspection_prerequisites_required', 409)
    try:
        assignment = authority['assignment_revision']
        proof_revision = authority['proof_revision']
        source_revision = authority['source_revision']
        checklist_revision = authority['checklist_revision']
        if (type(assignment) is not int or assignment < 1 or assignment != original['expert_assignment_revision']
                or any(type(v) is not int or v < 1 for v in (proof_revision, source_revision, checklist_revision))):
            raise ValueError('inspection_revisions_changed')
        evidence = authority['evidence_refs']
        if not isinstance(evidence, list) or not 1 <= len(evidence) <= 12:
            raise ValueError('evidence_unavailable')
        evidence = [str(UUID(item)) for item in evidence]
        if len(evidence) != len(set(evidence)):
            raise ValueError('evidence_unavailable')
        money = order['money']
        trip = money['return_fee_minor']
        if type(trip) is not int or trip < 0 or order['return_line_accepted'] is not True:
            raise ValueError('return_line_unavailable')
        if saved is not None and (saved.payer_id != order['seller_id'] or saved.organization_id is not None):
            raise ValueError('saved_method_changed')
        operator = UUID(authority['responsible_operator_id'])
        if operator in (order['buyer_id'], order['seller_id'], query.actor_id):
            raise ValueError('inspection_duty_not_independent')
        return {'subject_id': str(query.subject_id), 'actor_id': str(query.actor_id),
                'organization_id': str(query.organization_id), 'watch_id': str(order['watch_id']),
                'watch_revision': order['watch_revision'], 'quote_id': str(order['quote_id']),
                'quote_revision': order['quote_revision'], 'policy_revision': order['policy_revision'],
                'source_revision': source_revision, 'assignment_revision': assignment,
                'seller_id': str(order['seller_id']), 'buyer_id': str(order['buyer_id']), 'expert_id': str(query.actor_id),
                'expert_independent': True, 'authorized': True, 'seller_kind': 'private',
                'commitment_current': True, 'payment_state': 'paid_held',
                'payment_operation_id': str(order['payment_operation_id']), 'payment_revision': order['payment_revision'],
                'custody_receipt_id': original['receipt_id'],
                'responsible_operator_id': str(operator),
                'custody_watch_revision': original['watch_revision'], 'custody_to_actor': original['to_actor'],
                'authorized_recipient': original['to_actor'], 'received_at': original['last_receipt_at'],
                'custody_current': True, 'incident_open': False, 'proof_revision': proof_revision,
                'checklist_revision': checklist_revision, 'evidence_refs': evidence,
                'currency': 'USD', 'price_minor': money['price_minor'], 'buyer_fee_minor': money['buyer_fee_minor'],
                'seller_commission_minor': money['seller_commission_minor'], 'return_trip_minor': trip,
                'return_line_accepted': True, 'saved_simulated_method_id': str(saved.id) if saved else None,
                'checked_at': now.isoformat(), 'valid_until': query.hold_until.isoformat()}, saved
    except (KeyError, ValueError, TypeError, AttributeError):
        raise ConnectionError('inspection_binding_unavailable') from None


@router.post('/internal/v1/sale-handoff-access')
async def sale_handoff_access(request: Request):
    service(request, 'trust')
    query = await command_body(request, SaleAccess)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, query.order_id)
            if order['order_kind'] != 'sale':
                raise refuse('sale_scope_denied', 403)
            facts = await locked_facts(tx, order)
            handoff = query.handoff
            claim = handoff.receipt_claim
            if (claim.watch_id, handoff.watch_revision, handoff.quote_id, handoff.quote_revision, handoff.policy_revision) != (
                facts['watch_id'], facts['watch_revision'], facts['quote_id'], facts['quote_revision'], facts['policy_revision'],
            ):
                raise refuse('sale_binding_changed', 409)
            ports = getattr(request.app.state, 'inspection_assignment', None)
            if ports is None:
                raise ConnectionError('sale_scope_unavailable')
            now = await tx.fetchval('SELECT clock_timestamp()')
            if not now < query.hold_until <= now + timedelta(seconds=5) or claim.source != 'approved_proof':
                raise refuse('sale_proof_required', 403)
            cutoff = max(query.hold_until, await transaction_deadline(tx) + timedelta(seconds=1))
            operator = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE',
                                        query.order_id)
            if operator is None:
                raise ConnectionError('sale_duty_unavailable')
            permission = ('custody.proof.approve' if query.purpose == 'review' else
                          'custody.expert.receive' if handoff.action == 'expert_receipt' else None)
            await identity_permission(ports, tx, query.actor_id, query.organization_id, query.session_id, permission, cutoff)
            expert = None
            if facts['seller_kind'] == 'private':
                # A role-only Trust fence, independent of inspection/proof policy.
                roles = await ports.read('sale_roles', dict, tx,
                    binding={'order_authority': facts, 'qualified_through': cutoff})
                expert = UUID(roles['expert_id'])
                if UUID(roles['responsible_operator_id']) != operator or expert in (facts['buyer_id'], facts['seller_id'], operator):
                    raise PermissionError('sale_duty_changed')
                if query.purpose == 'attest' and handoff.action == 'expert_receipt' and query.organization_id != UUID(roles['organization_id']):
                    raise PermissionError('sale_scope_changed')
            receiver = {'expert_receipt': expert, 'buyer_receipt': facts['buyer_id'],
                        'return_receipt': facts['seller_id']}[handoff.action]
            if (claim.recipient != receiver or (query.purpose == 'attest' and query.actor_id != receiver)
                    or (query.purpose == 'review' and (query.organization_id is not None or query.actor_id != operator
                        or query.actor_id in (facts['buyer_id'], facts['seller_id'], expert)))
                    or (handoff.action == 'expert_receipt' and facts['seller_kind'] != 'private')
                    or handoff.expected_revision != (facts['custody'] or {}).get('revision', 0)):
                raise refuse('sale_scope_denied', 403)
            terms_source = getattr(request.app.state, 'sale_custody_terms', None)
            if terms_source is None:
                raise ConnectionError('sale_terms_unavailable')
            binding = {'context': {'actor_id': query.actor_id, 'organization_id': query.organization_id},
                       'order_id': query.order_id, 'order_authority': facts, 'handoff': handoff,
                       'purpose': query.purpose, 'required_through': cutoff}
            access = Qualification(actor_id=query.actor_id, organization_id=query.organization_id,
                actor_is_currently_qualified=True, qualified_through=cutoff, operator_id=operator, expert_id=expert,
                assignment_revision=None, proof_revision=None)
            terms = await sale_delivery_terms(terms_source, tx, binding, access, proof_access=True)
            if terms.source_revision != handoff.source_revision or handoff.action not in terms.permitted_actions:
                raise PermissionError('sale_terms_changed')
            await retain_watch_fence(tx, facts['watch_id'], hashlib.sha256(query.model_dump_json().encode()).hexdigest(), query.hold_until)
            keys = ('seller_kind','seller_id','buyer_id','watch_id','watch_revision','quote_id','quote_revision','policy_revision')
            result = {key: str(facts[key]) if isinstance(facts[key], UUID) else facts[key] for key in keys}
            return JSONResponse(result | {'query': query.model_dump(mode='json'), 'permitted': True,
                'held_until': query.hold_until.isoformat(),
                'business_id': str(facts['organization_id']) if facts['organization_id'] else None,
                'expert_id': str(expert) if expert else None, 'operator_id': str(operator)},
                headers={'Cache-Control': 'no-store'})
    except PermissionError:
        raise refuse('sale_scope_denied', 403) from None
    except (ConnectionError, TimeoutError, ValueError, TypeError, KeyError):
        raise refuse('sale_scope_unavailable', 503) from None


@router.post('/internal/v1/private-inspection-authority')
async def inspection(request: Request):
    service(request, 'trust')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 8192:
            raise refuse('inspection_request_too_large', 413)
        raw.extend(chunk)
    try:
        query = TypeAdapter(AuthorityQuery).validate_json(raw)
    except ValidationError:
        raise refuse('invalid_inspection_query', 422) from None
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, query.subject_id)
            if order['order_kind'] != 'sale':
                raise refuse('inspection_scope_denied', 403)
            facts = await locked_facts(tx, order)
            authority = await bind_expert(request, tx, query, facts)
            now = await tx.fetchval('SELECT clock_timestamp()')
            if not now < query.hold_until <= now + timedelta(seconds=5):
                raise refuse('invalid_inspection_deadline', 409)
            result = {'query': query.model_dump(mode='json'), 'held_until': query.hold_until.isoformat()}
            if facts['seller_kind'] in ('dealer', 'brand'):
                result |= {'route': 'business_assurance', 'seller_kind': facts['seller_kind']}
            else:
                source, saved = private_source(facts, authority, query, now, await saved_method(tx, facts['seller_id']))
                disposition = decoded(await tx.fetchval('''SELECT d.receipt FROM l24_inspection_return_dispositions d
                    JOIN l13_money_operations m ON m.id=d.collection_operation_id AND m.order_id=d.order_id
                    JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
                    JOIN l13_movement_origins origin ON origin.operation_id=m.id AND origin.operation_revision=m.revision
                    WHERE d.order_id=$1 AND m.state='confirmed' AND p.currency='USD' AND p.total_minor=m.amount_minor
                      AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations_active r WHERE r.order_id=d.order_id)''',query.subject_id))
                instruction = None
                if disposition is not None:
                    instruction = {'id':disposition['operation_id'],**{key:disposition[key] for key in (
                        'collection_operation_id','collection_revision','inspection_revision','custody_receipt_id')}}
                result |= {'route': 'independent_inspection', 'source': source, 'order_revision': facts['order_revision'],
                           'saved_method': saved.model_dump(mode='json') if saved else None, 'return_instruction': instruction}
            await tx.execute('DELETE FROM l24_eligibility_watch_fences WHERE watch_id=$1 AND held_until<=clock_timestamp()',
                             facts['watch_id'])
            await tx.execute('INSERT INTO l24_eligibility_watch_fences VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
                             facts['watch_id'], hashlib.sha256(raw).hexdigest(), query.hold_until)
        return JSONResponse(result, headers={'Cache-Control': 'no-store'})
    except PermissionError:
        raise refuse('inspection_scope_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('inspection_authority_unavailable', 503) from None
