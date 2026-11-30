"""Forward exact sale-bound inspection operations without trusting client authority flags."""

import asyncio
from datetime import timedelta
from uuid import UUID

from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import Field, StrictInt

from service_app.authority_transport import transaction_deadline
from service_app.locked_facts import locked_facts
from service_app.orders_dependencies import principal
from service_app.orders_kernel import audit, lock_order
from service_app.request_body import command_body
from service_app.sale_qualification import identity_permission
from service_app.saved_seller_method import saved_method
from .inspection import refuse

router = APIRouter()


class Assignment(Contract):
    operation_id: UUID
    expected_revision: StrictInt = Field(ge=0, lt=2**31-1)
    order_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    organization_id: UUID
    expert_id: UUID
    responsible_operator_id: UUID
    reason: str = Field(min_length=3, max_length=2000)


class Evidence(Contract):
    operation_id: UUID
    order_id: UUID
    assignment_revision: StrictInt = Field(ge=1)
    custody_receipt_id: str = Field(min_length=1, max_length=100, pattern=r'^[A-Za-z0-9_-]+$')
    proof_revision: StrictInt = Field(ge=1)
    observation: str = Field(min_length=3, max_length=3000)


class Recovery(Contract):
    order_id: UUID
    expected_inspection_revision: StrictInt = Field(ge=1)


def private(value, status=200):
    return JSONResponse(value, status_code=status, headers={'Cache-Control': 'no-store'})


async def locked(request, tx, order_id):
    order = await lock_order(tx, order_id)
    facts = await locked_facts(tx, order)
    if order['order_kind'] != 'sale' or facts['seller_kind'] != 'private' or not facts['commitment_current']:
        raise PermissionError('inspection_scope_denied')
    port = getattr(request.app.state, 'inspection_assignment', None)
    if port is None or port.transport is None:
        raise ConnectionError('inspection_unavailable')
    cutoff = await transaction_deadline(tx) + timedelta(seconds=1)
    return order, facts, port, cutoff


def check_key(body, key):
    if key != str(body.operation_id):
        raise refuse('operation_key_mismatch', 422)


@router.post('/v1/operations/private-inspection-assignments')
async def assign(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    body = await command_body(request, Assignment)
    check_key(body, idempotency_key)
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            order, facts, ports, deadline = await locked(request, tx, body.order_id)
            user = actor.actor.subject_id
            if (actor.actor.organization_id is not None or user in (facts['buyer_id'], facts['seller_id'], body.expert_id)
                    or len({facts['buyer_id'], facts['seller_id'], body.expert_id, body.responsible_operator_id}) != 4
                    or body.watch_revision != facts['watch_revision'] or len(body.reason.strip()) < 3):
                raise PermissionError('inspection_scope_denied')
            await identity_permission(ports, tx, user, None, actor.actor.session_id, 'custody.inspection.assign', deadline)
            await identity_permission(ports, tx, body.expert_id, body.organization_id, None, 'custody.expert.receive', deadline)
            await identity_permission(ports, tx, body.responsible_operator_id, None, None, 'custody.proof.approve', deadline)
            assigned = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR UPDATE', body.order_id)
            if assigned is not None and assigned != body.responsible_operator_id:
                raise refuse('original_payment_duty_retained', 409)
            if assigned is None and await tx.fetchval('''SELECT 1 FROM l24_eligibility_watch_fences
                WHERE watch_id=$1 AND held_until>clock_timestamp()''', facts['watch_id']):
                raise ConnectionError('inspection_fenced')
            result = await ports.transport.request_json('trust', 'POST', '/internal/v1/private-inspection-assignments/commands',
                binding=body.model_dump(mode='json') | {'actor_id': user, 'watch_id': facts['watch_id'],
                    'buyer_id': facts['buyer_id'], 'seller_id': facts['seller_id'], 'qualified_through': deadline, 'permitted': True})
            expected = {'schema_version': 1, 'operation_id': str(body.operation_id), 'assignment_revision': body.expected_revision + 1}
            if result != expected:
                raise ConnectionError('inspection_assignment_unconfirmed')
            if assigned is None:
                await tx.execute('INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)',
                                 order['id'], body.responsible_operator_id)
            await audit(tx, order['id'], 'user:' + str(user), 'inspection-assignment', 'Scoped independent inspection roles',
                        result['assignment_revision'])
            return private(result)
    except PermissionError:
        raise refuse('inspection_assignment_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('inspection_assignment_unavailable', 503) from None


@router.post('/v1/private-inspection-evidence')
async def evidence(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    body = await command_body(request, Evidence)
    check_key(body, idempotency_key)
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            _, facts, ports, deadline = await locked(request, tx, body.order_id)
            user, org = actor.actor.subject_id, actor.actor.organization_id
            origin, current = facts['original_expert_receipt'] or {}, facts['custody'] or {}
            if (org is None or body.custody_receipt_id != origin.get('receipt_id') or body.proof_revision != origin.get('revision')
                    or body.assignment_revision != origin.get('expert_assignment_revision') or not facts['paid_held']
                    or (current.get('state'), current.get('held'), current.get('custodian'), current.get('receipt_id')) != (
                        'expert_received', False, str(user), body.custody_receipt_id)
                    or origin.get('watch_revision') != facts['watch_revision'] or len(body.observation.strip()) < 3):
                raise PermissionError('inspection_evidence_denied')
            await identity_permission(ports, tx, user, org, actor.actor.session_id, 'custody.expert.receive', deadline)
            result = await ports.transport.request_json('trust', 'POST', '/internal/v1/private-inspection-evidence',
                binding=body.model_dump(mode='json') | {'actor_id': user, 'organization_id': org, 'watch_id': facts['watch_id'],
                    'watch_revision': facts['watch_revision'], 'qualified_through': deadline, 'permitted': True})
            if result != {'schema_version': 1, 'evidence_id': str(body.operation_id)}:
                raise ConnectionError('inspection_evidence_unconfirmed')
            return private(result)
    except PermissionError:
        raise refuse('inspection_evidence_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('inspection_evidence_unavailable', 503) from None


@router.post('/v1/operations/private-inspection-collection-recovery')
async def recover(request: Request, actor=Depends(principal)):
    body = await command_body(request, Recovery)
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            _, facts, ports, deadline = await locked(request, tx, body.order_id)
            user = actor.actor.subject_id
            assigned = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE', body.order_id)
            origin, custody = facts['original_expert_receipt'] or {}, facts['custody'] or {}
            if (actor.actor.organization_id is not None or assigned != user or not origin
                    or custody.get('custodian') != origin.get('expert_custodian')
                    or custody.get('expert_receipt_id') != origin.get('receipt_id')
                    or facts['watch_revision'] != origin.get('watch_revision') or facts['payment_operation_id'] is None
                    or facts['return_line_accepted'] is not True or facts['money_reconciliation']):
                raise PermissionError('inspection_recovery_denied')
            await identity_permission(ports, tx, user, None, actor.actor.session_id, 'custody.proof.approve', deadline)
            method = await saved_method(tx, facts['seller_id'])
            if method is None:
                raise refuse('seller_method_required', 409)
            exact = {key: facts[key] for key in ('watch_id','watch_revision','quote_id','quote_revision','policy_revision',
                                                'order_revision','payment_operation_id','seller_id')}
            result = await ports.transport.request_json('trust', 'POST', '/internal/v1/private-inspection-collection-recovery',
                binding=body.model_dump(mode='json') | exact | {'actor_id': user, 'custody_receipt_id': origin['receipt_id'],
                    'proof_revision': origin['revision'], 'saved_method': method, 'return_line_accepted': True,
                    'source_current': True, 'qualified_through': deadline, 'permitted': True})
            try:
                if result['schema_version'] != 1 or result['state'] != 'pending' or not UUID(result['charge_operation_id']):
                    raise ValueError('invalid_pending_receipt')
            except (KeyError, ValueError, TypeError):
                raise ConnectionError('collection_recovery_unconfirmed') from None
            return private(result, 202)
    except PermissionError:
        raise refuse('inspection_recovery_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('inspection_recovery_unavailable', 503) from None
