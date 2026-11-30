"""Retain scoped consent withdrawal without changing an existing obligation."""

import asyncio
import os
from typing import Literal
from uuid import UUID

from bt_bulkheads import DependencyClient
from bt_contracts_core.models import Contract, EventEnvelope
from bt_events import OutboxRelay, enqueue
from bt_runtime.app.db import unit_of_work
from bt_runtime.event_http import build_event_router
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import Field, StrictInt, ValidationError

from service_app.consent_scope import consent_withdrawn, lock_consent_scope
from service_app.orders_dependencies import delivery_headers, principal
from service_app.orders_kernel import decoded, lock_order
from .native import refuse


class Withdrawal(Contract):
    consent_id: UUID
    request_id: UUID
    request_revision: StrictInt = Field(ge=1, lt=2**31)
    buyer_id: UUID
    brand_id: UUID
    revision: StrictInt = Field(ge=2, lt=2**31)
    status: Literal['withdrawal_pending']


async def apply(tx, event):
    try:
        body = Withdrawal.model_validate(event.data)
    except ValidationError:
        raise refuse('withdrawal_invalid', 422) from None
    if event.subject != str(body.consent_id):
        raise refuse('withdrawal_invalid', 422)
    await lock_consent_scope(tx, body.request_id)
    if await tx.fetchval('''SELECT 1 FROM l24_consent_watch_holds h JOIN l24_eligibility_watch_fences f
        USING (watch_id,binding_hash) WHERE h.request_id=$1 AND h.request_revision=$2 AND h.buyer_id=$3
        AND h.brand_id=$4 AND f.held_until>clock_timestamp() LIMIT 1''',
        body.request_id, body.request_revision, body.buyer_id, body.brand_id):
        raise refuse('consent_admission_in_flight', 503)
    row = await tx.fetchrow('''INSERT INTO l24_consent_withdrawals AS prior VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(consent_id) DO UPDATE SET consent_revision=GREATEST(prior.consent_revision,EXCLUDED.consent_revision)
        WHERE (prior.request_id,prior.request_revision,prior.buyer_id,prior.brand_id)=
              (EXCLUDED.request_id,EXCLUDED.request_revision,EXCLUDED.buyer_id,EXCLUDED.brand_id)
        RETURNING consent_id''', body.consent_id, body.request_id, body.request_revision,
        body.buyer_id, body.brand_id, body.revision)
    if row is None:
        raise refuse('withdrawal_scope_conflict', 409)
    await enqueue(tx, EventEnvelope(type='orders.consent-fenced.v1', source='orders', subject=str(body.consent_id),
        request_id=event.request_id, data={'consent_id': str(body.consent_id), 'revision': body.revision}),
        ['eligibility-consent'])


router = APIRouter()
_events = build_event_router('orders.consent.v1', {'eligibility.consent-withdrawal-requested.v1': ('eligibility', apply)})


@router.post('/internal/v1/consent-withdrawals')
async def receive(event: EventEnvelope, request: Request):
    return await _events.routes[0].endpoint(event, request)


@router.get('/v1/orders/{order_id}/customization-consent')
async def status(order_id: UUID, request: Request, actor=Depends(principal)):
    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, order_id)
        if (order['order_kind'] != 'customization_job' or order['buyer_id'] != actor.actor.subject_id
                or actor.actor.organization_id is not None):
            raise refuse('customization_order_unknown', 404)
        binding = decoded(await tx.fetchval('SELECT binding FROM l13_job_bindings WHERE order_id=$1', order_id))
        if binding is None:
            raise refuse('customization_order_unavailable', 503)
        request_id = UUID(binding['request_id'])
        withdrawn = await consent_withdrawn(tx, request_id, binding['request_revision'], order['buyer_id'],
                                            order['organization_id'])
    return JSONResponse({'order_id': str(order_id), 'request_id': str(request_id), 'consent_withdrawn': withdrawn,
                         'next_action': 'separate_cancellation_request' if withdrawn else None},
                        headers={'Cache-Control': 'no-store'})


class EligibilityEvents(DependencyClient):
    async def request(self, method, path, **options):
        return await super().request(method, '/internal/v1/events', **options)


async def relay(app, stop):
    if not os.environ.get('BT_SERVICE_AUTH_PRIVATE_KEY'):
        await stop.wait()
        return
    destination = EligibilityEvents('eligibility-consent', os.environ.get('BT_ELIGIBILITY_URL', 'http://eligibility:8000'),
                                    timeout=0.8, concurrency=2)
    try:
        queue = OutboxRelay(app.state.pool, {'eligibility-consent': destination},
                            headers=lambda _: delivery_headers('eligibility'), batch_size=8, concurrency=2)
        while not stop.is_set():
            await queue.tick()
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass
    finally:
        await destination.aclose()
