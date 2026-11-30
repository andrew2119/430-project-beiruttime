"""Exact private simulation route chosen by the seller for their own obligations."""

from typing import Literal
from uuid import UUID

from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import Field, StrictInt

from service_app.orders_dependencies import principal
from service_app.request_body import command_body
from service_app.saved_seller_method import lock_seller_method, method_fact

router = APIRouter()


class Select(Contract):
    operation_id: UUID
    expected_revision: StrictInt = Field(ge=0, lt=2**63-1)
    route: Literal['card','whish','omt']


def seller(actor):
    if actor.actor.organization_id is not None or 'private_seller' not in actor.roles:
        raise PublicError('seller_method_denied', 'Current private seller scope is required.', status=403)
    return actor.actor.subject_id


def value(row):
    return JSONResponse({'schema_version': 1, 'revision': row['revision'] if row else 0,
        'method': method_fact(row).model_dump(mode='json') if row else None}, headers={'Cache-Control': 'no-store'})


@router.get('/v1/simulated-seller-method')
async def current(request: Request, actor=Depends(principal)):
    identity = seller(actor)
    async with unit_of_work(request.app.state.pool) as tx:
        return value(await lock_seller_method(tx, identity))


@router.post('/v1/simulated-seller-method')
async def select(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    identity = seller(actor)
    body = await command_body(request, Select, limit=2048)
    if idempotency_key != str(body.operation_id):
        raise PublicError('operation_key_mismatch', 'Retry the same simulated method selection.', status=422)
    async with unit_of_work(request.app.state.pool) as tx:
        current_method = await lock_seller_method(tx, identity)
        prior = await tx.fetchrow('SELECT * FROM l13_saved_seller_methods WHERE id=$1', body.operation_id)
        if prior is not None:
            if prior['seller_id'] != identity:
                raise PublicError('operation_unknown', 'Selection not found.', status=404)
            if (prior['expected_revision'], prior['route']) != (body.expected_revision, body.route):
                raise PublicError('operation_conflict', 'Retry the original selection.', status=409)
            return value(prior)
        revision = current_method['revision'] if current_method else 0
        if body.expected_revision != revision:
            raise PublicError('stale_revision', 'Reload the current simulated method.', status=409)
        inserted = await tx.fetchrow('''INSERT INTO l13_saved_seller_methods(id,seller_id,revision,route,expected_revision)
             VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING RETURNING *''',
                                     body.operation_id, identity, revision + 1, body.route, revision)
        if inserted is None:
            raise PublicError('operation_unknown', 'Selection not found.', status=404)
        return value(inserted)
