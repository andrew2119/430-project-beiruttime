"""Retain the independent remedy before the one journal reserves money."""

from datetime import timedelta
from typing import Literal
from uuid import UUID

from bt_contracts_core.models import Contract
from pydantic import AwareDatetime, Field, StrictInt, ValidationError

from .authority_transport import transaction_deadline
from .orders_kernel import decoded


class Basis(Contract):
    kind: Literal['reviewed_dispute','authorized_cancellation']
    operation_id: UUID
    order_id: UUID
    watch_id: UUID
    buyer_id: UUID
    reviewer_id: UUID
    executor_id: UUID
    held_until: AwareDatetime
    payment_operation_id: UUID
    source_id: UUID
    source_revision: StrictInt = Field(ge=1)
    quote_id: UUID
    quote_revision: StrictInt = Field(ge=1)
    policy_revision: StrictInt = Field(ge=1)
    principal_minor: StrictInt = Field(gt=0, le=9_007_199_254_740_991)


async def verify(source, tx, order, movement, intent, *, original=None):
    if source is None:
        raise ConnectionError('remedy_authority_unavailable')
    binding = {'order_authority': order, 'movement': movement, 'intent': intent, 'original_disposition': original}
    try:
        accepted = await source.read('admitted_sale_refund_basis', Basis, tx, binding, binding=binding)
    except (ValueError, ValidationError):
        raise ConnectionError('remedy_authority_invalid') from None
    if ((accepted.order_id, accepted.watch_id, accepted.buyer_id, accepted.executor_id, accepted.payment_operation_id,
            accepted.source_id, accepted.source_revision, accepted.quote_id, accepted.quote_revision, accepted.policy_revision) != (
            movement.order_id, movement.watch_id, order['buyer_id'], movement.actor_id, order['payment_operation_id'],
            movement.source_id, movement.source_revision, movement.quote_id, movement.quote_revision, order['policy_revision'])
            or accepted.payment_operation_id != movement.original_payment_attempt_id
            or accepted.reviewer_id in (order['buyer_id'], order['seller_id'])
            or not movement.amount_minor <= accepted.principal_minor <= order['money']['price_minor']):
        raise PermissionError('remedy_scope_changed')
    if accepted.held_until < await transaction_deadline(tx) + timedelta(seconds=1):
        raise ConnectionError('remedy_authority_unfenced')
    immutable = accepted.model_dump(mode='json', exclude={'held_until'})
    if original is not None and immutable != original:
        raise PermissionError('original_remedy_changed')
    return accepted


async def retain(source, tx, order, movement, intent):
    from .locked_facts import locked_facts

    facts = await locked_facts(tx, order)
    decision = await verify(source, tx, facts, movement, intent)
    if decision.kind != 'reviewed_dispute' or str(decision.reviewer_id) != intent.reviewer_id:
        raise PermissionError('reviewed_dispute_required')
    import json
    inserted = await tx.fetchval('''INSERT INTO l24_sale_refund_bases VALUES($1,$2,$3,$4::jsonb,$5::jsonb)
        ON CONFLICT DO NOTHING RETURNING movement_id''', movement.operation_id, movement.order_id, decision.operation_id,
        json.dumps(decision.model_dump(mode='json', exclude={'held_until'})), intent.model_dump_json())
    if inserted is None:
        raise PermissionError('remedy_already_bound')


async def current(source, tx, facts, movement):
    row = await tx.fetchrow('SELECT * FROM l24_sale_refund_bases WHERE movement_id=$1 AND order_id=$2',
                            movement.operation_id, movement.order_id)
    if row is None:
        return None
    return await verify(source, tx, facts, movement, decoded(row['intent']), original=decoded(row['disposition']))
