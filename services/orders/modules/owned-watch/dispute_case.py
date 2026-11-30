"""Project exact Orders evidence for Trust's independently authorized dispute case."""

import asyncio
from datetime import datetime, timedelta
from hashlib import sha256
from uuid import UUID

from bt_contracts.orders.releases.v1 import Context
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt

from service_app.custody_receipts import accepted_receipt_deadline, buyer_handoff_recipient, operation
from service_app.locked_facts import locked_facts
from service_app.orders_dependencies import service
from service_app.orders_kernel import lock_order
from service_app.request_body import command_body
from .native import refuse, retain_watch_fence

router = APIRouter()


class Query(Contract):
    order_id: UUID
    actor_id: UUID
    organization_id: UUID | None
    session_id: str = Field(min_length=1,max_length=200)
    hold_until: AwareDatetime


class Duty(Contract):
    query: Query
    held_until: AwareDatetime
    assignment_revision: StrictInt = Field(ge=1)
    reviewer_id: UUID
    responsible_operator_id: UUID
    business_responders: tuple[UUID,...] = Field(max_length=30)


async def buyer_receipt(tx, order, facts, minimum):
    current = facts['custody'] or {}
    actual = facts['original_receipt'] or {}
    if actual.get('state') == 'returned' and actual.get('buyer_received_at'):
        receipt_id = await tx.fetchval('''SELECT operation_id FROM l24_custody_operations p
            JOIN l24_custody_origins o USING(operation_id) WHERE p.order_id=$1
              AND p.result::jsonb->>'state'='received' AND p.operation_id=p.result::jsonb->>'receipt_id'
              AND p.result::jsonb->>'buyer_received_at'=$2 ORDER BY p.revision DESC LIMIT 1''',
            str(order['id']), current.get('buyer_received_at'))
        actual = await operation(tx, order['id'], receipt_id, require_origin=True) or {}
    received = actual.get('last_receipt_at')
    if (actual.get('state') != 'received' or received != actual.get('buyer_received_at')
            or received != current.get('buyer_received_at') or not actual.get('receipt_id')
            or buyer_handoff_recipient(actual, actual, order['buyer_id']) is None
            or (actual.get('watch_id'),actual.get('watch_revision'),actual.get('quote_id'),
                actual.get('quote_revision'),actual.get('policy_revision')) != (
                str(facts['watch_id']),facts['watch_revision'],str(facts['quote_id']),facts['quote_revision'],facts['policy_revision'])
            or accepted_receipt_deadline(actual, minimum) is None):
        raise ConnectionError('buyer_receipt_unavailable')
    return actual['receipt_id'], datetime.fromisoformat(received)


@router.post('/internal/v1/dispute-case-authority')
async def current(request: Request):
    service(request, 'trust')
    query = await command_body(request, Query)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, query.order_id)
            facts = await locked_facts(tx, order)
            now = await tx.fetchval('SELECT clock_timestamp()')
            if not now < query.hold_until <= now+timedelta(seconds=5):
                raise refuse('dispute_cutoff_invalid',409)
            if facts['payment_operation_id'] is None or not facts['commitment_current'] or not facts['policy_revision']:
                raise ConnectionError('dispute_order_unavailable')
            if query.organization_id is not None and query.organization_id != order['organization_id']:
                raise PermissionError('dispute_scope_denied')
            private_sale = facts['order_kind']=='sale' and facts['seller_kind']=='private'
            receipt_id,received = await buyer_receipt(tx,order,facts,72 if private_sale else 168)
            port = getattr(request.app.state,'inspection_assignment',None)
            provider = getattr(request.app.state,'release_current_provider',None)
            if port is None:
                raise ConnectionError('dispute_sources_unavailable')
            operator = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE',order['id'])
            if operator is None:
                raise ConnectionError('dispute_duty_unavailable')
            submitted = query.model_dump(mode='json')
            duty = Duty.model_validate(await port.transport.request_json('identity','POST','/internal/v1/dispute-case-access-fences',
                binding={'query':submitted,'buyer_id':str(order['buyer_id']),'seller_id':str(order['seller_id']),
                         'seller_organization_id':str(order['organization_id']) if order['organization_id'] else None,
                         'responsible_operator_id':str(operator)}))
            parties = (order['buyer_id'],order['seller_id'])
            if (duty.query != query or duty.held_until < query.hold_until or duty.responsible_operator_id != operator
                    or duty.reviewer_id in (*parties,*duty.business_responders) or operator in parties
                    or (query.organization_id is None and query.actor_id not in (*parties,duty.reviewer_id))
                    or (query.organization_id is not None and query.actor_id not in duty.business_responders)):
                raise PermissionError('dispute_duty_changed')
            destination = None
            if provider is not None:
                try:
                    destination = await provider.payout_recipient(tx,Context(actor_id=operator,
                        organization_id=order['organization_id']),order['id'])
                except (ConnectionError,PermissionError,TimeoutError):
                    # Only release needs this optional, independently verified destination.
                    pass
            if await tx.fetchval('SELECT clock_timestamp()') >= query.hold_until:
                raise ConnectionError('dispute_cutoff_elapsed')
            await retain_watch_fence(tx, facts['watch_id'], sha256(query.model_dump_json().encode()).hexdigest(),query.hold_until)
            org = order['organization_id']
            money = facts['money']
            ready = (order['state']=='paid_held' and not facts['money_reconciliation'] and not facts['work_held']
                     and not (facts['custody'] or {}).get('held') and facts['payment_posted_at']<=received<=now)
            return JSONResponse({'query':submitted,'held_until':query.hold_until.isoformat(),'facts':{
                'subject_id':str(order['id']),'watch_id':str(order['watch_id']),'buyer_id':str(order['buyer_id']),
                'seller_id':str(order['seller_id']),'organization_id':str(org) if org else None,'revision':order['revision'],
                'assignment_revision':duty.assignment_revision,'reviewer_id':str(duty.reviewer_id),
                'kind':'private_watch' if private_sale else 'business_watch' if facts['order_kind']=='sale' else 'job',
                'received_at':received.isoformat(),'receipt_id':receipt_id,'quote_id':str(order['quote_id']),
                'quote_revision':facts['quote_revision'],'policy_revision':facts['policy_revision'],
                'payment_revision':facts['payment_revision'],'principal_minor':money['price_minor'],
                'buyer_fee_minor':money['buyer_fee_minor'],'business_fee_minor':money['seller_commission_minor'],
                'recipient_id':str(destination.id) if destination else None,'ready':ready,'responsible_operator_id':str(operator),
                'business_responders':list(map(str,duty.business_responders)),
            }},headers={'Cache-Control':'no-store'})
    except PermissionError:
        raise refuse('dispute_scope_denied',403) from None
    except (ConnectionError, TimeoutError, TypeError, ValueError, KeyError):
        raise refuse('dispute_case_authority_unavailable',503) from None
