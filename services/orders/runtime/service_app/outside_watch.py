"""Verify Catalog's current fenced confirmation for an exact outside-watch intake."""

import os
from uuid import UUID

from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts_core.models import Contract
from pydantic import Field, StrictInt
from typing import Literal

from .authority_transport import AuthorityTransport
from .orders_dependencies import delivery_headers
from .orders_kernel import decoded
from .seller_base import seller_base


class Confirmation(Contract):
    state: Literal['confirmed']
    receipt_id: UUID
    receipt_revision: StrictInt = Field(ge=1)
    confirmation_revision: StrictInt = Field(ge=1)


def scope(row):
    return {key: row[key] for key in ('request_id','request_revision','watch_id','buyer_id','brand_id')}


async def confirmation(tx, transport, receipt):
    value = await transport.request_fence(tx, 'catalog', '/internal/v1/customization-watch-confirmation/hold', scope(receipt))
    try:
        accepted = Confirmation.model_validate(value)
    except ValueError:
        raise ConnectionError('outside_confirmation_unavailable') from None
    if (accepted.receipt_id, accepted.receipt_revision) != (receipt['receipt_id'], receipt['receipt_revision']):
        raise PermissionError('outside_confirmation_changed')
    return accepted


async def classify(binding):
    client = DependencyClient('catalog', os.environ.get('BT_CATALOG_URL', 'http://catalog:8000'), timeout=0.8, concurrency=2)
    try:
        response = await client.request('GET', f'/internal/v1/customization-watch-confirmation/{binding.request_id}'
            f'?request_revision={binding.request_revision}', headers=delivery_headers('catalog'))
    except (RuntimeError, ValueError):
        raise ConnectionError('customization_watch_scope_unavailable') from None
    finally:
        await client.aclose()
    if isinstance(response, Unavailable) or response.status_code != 200:
        raise ConnectionError('customization_watch_scope_unavailable')
    try:
        value = response.json()
        exact = (str(binding.request_id), binding.request_revision, str(binding.watch_id), str(binding.buyer_id),
                 str(binding.organization_id))
        if tuple(value[key] for key in ('request_id','request_revision','watch_id','buyer_id','brand_id')) != exact:
            raise PermissionError('customization_watch_scope_changed')
        if value['kind'] not in ('outside','platform_purchase','seller_base'):
            raise ValueError('customization_watch_scope_unknown')
        return value['kind']
    except (ValueError, KeyError, TypeError):
        raise ConnectionError('customization_watch_scope_unavailable') from None


async def admit_allocation(tx, binding, watch, source, transport):
    if binding.order_kind != 'customization_job':
        if watch['sale_mode'] == 'owned_job':
            raise PermissionError('outside_watch_scope_changed')
        return None
    kind = await classify(binding)
    if kind == 'seller_base':
        if source is not None or await seller_base(tx, binding, watch) is None:
            raise PermissionError('seller_base_scope_changed')
        return None
    if kind == 'platform_purchase':
        if watch['sale_mode'] == 'owned_job' or source is None:
            raise PermissionError('customization_watch_scope_changed')
        return None
    if watch['sale_mode'] != 'owned_job':
        raise PermissionError('outside_watch_scope_changed')
    receipt = await tx.fetchrow('''SELECT * FROM l24_customization_intake_receipts
        WHERE request_id=$1 AND request_revision=$2 AND watch_id=$3 AND buyer_id=$4 AND brand_id=$5
          AND watch_revision=$6''', binding.request_id, binding.request_revision, binding.watch_id, binding.buyer_id,
                                binding.organization_id, binding.expected_revision)
    if receipt is None:
        raise PermissionError('outside_intake_required')
    held = await confirmation(tx, transport, receipt)
    await tx.execute('INSERT INTO l24_customization_confirmed_orders VALUES($1,$2,$3)',
                     binding.order_id, held.receipt_id, held.confirmation_revision)
    return held


async def confirm_order(tx, order):
    """Revalidate the original confirmation after allocation, before charging or starting work."""
    if order.get('order_kind') != 'customization_job':
        return
    watch_mode = await tx.fetchval('SELECT sale_mode FROM l08_watches WHERE id=$1 FOR SHARE', order['watch_id'])
    if watch_mode is None:
        raise ConnectionError('customization_watch_unavailable')
    if watch_mode != 'owned_job':
        return
    receipt = await tx.fetchrow('''SELECT i.*,c.confirmation_revision FROM l24_customization_confirmed_orders c
        JOIN l24_customization_intake_receipts i ON i.receipt_id=c.receipt_id WHERE c.order_id=$1''', order['id'])
    allocation = decoded(await tx.fetchval('SELECT binding FROM l13_job_bindings WHERE order_id=$1', order['id']))
    if (receipt is None or allocation is None
            or (receipt['watch_id'],receipt['buyer_id'],receipt['brand_id']) != (order['watch_id'],order['buyer_id'],order['organization_id'])
            or str(receipt['request_id']) != allocation['request_id'] or receipt['request_revision'] != allocation['request_revision']):
        raise PermissionError('outside_confirmation_missing')
    transport = AuthorityTransport()
    try:
        held = await confirmation(tx, transport, receipt)
    finally:
        await transport.close()
    if held.confirmation_revision != receipt['confirmation_revision']:
        raise PermissionError('outside_confirmation_changed')
