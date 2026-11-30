"""Use the native assessment order and exact physical confirmation before charging."""

from uuid import UUID
from pydantic import AwareDatetime, Field, StrictInt, ValidationError
from typing import Literal
from bt_contracts_core.models import Contract

from .authority_transport import transaction_deadline
from .orders_kernel import decoded, dispute_held, lock_watch


class AssessmentOffer(Contract):
    state: Literal['accepted']
    operation_id: UUID
    request_id: UUID
    request_revision: StrictInt = Field(ge=1)
    buyer_id: UUID
    organization_id: UUID
    offer_id: UUID
    offer_revision: StrictInt = Field(ge=1)
    policy_revision: StrictInt = Field(ge=1)
    amount_minor: StrictInt = Field(gt=0, le=999999999999)
    currency: Literal['USD']
    decided_at: AwareDatetime


async def accepted_offer(tx, source, command, buyer):
    if source is None or source.transport is None:
        raise ConnectionError('assessment_offer_unavailable')
    binding = {'operation_id': command['fee_acceptance_operation_id'], 'request_id': command['request_id'],
               'request_revision': command['request_revision'], 'buyer_id': str(buyer),
               'organization_id': command['organization_id'], 'offer_id': command['quote_id'],
               'offer_revision': command['quote_revision']}
    value = await source.transport.request_fence(tx, 'pricing', '/internal/v1/assessment-fee-decision-fences', binding)
    try:
        proof = AssessmentOffer.model_validate(value)
    except ValidationError:
        raise ConnectionError('assessment_offer_invalid') from None
    if proof.model_dump(mode='json', include=set(binding)) != binding:
        raise PermissionError('assessment_offer_changed')
    return proof


class Confirmation(Contract):
    state: Literal['confirmed', 'rejected']
    request_id: UUID
    organization_id: UUID
    watch_id: UUID
    order_id: UUID
    request_revision: StrictInt = Field(ge=1)
    custody_receipt_id: UUID
    custody_receipt_revision: StrictInt = Field(ge=1)
    watch_revision: StrictInt = Field(ge=1)
    incident_revision: StrictInt = Field(ge=0)
    recorded_at: AwareDatetime


async def assessment(tx, order):
    if order['order_kind'] != 'service_job':
        return None
    return await tx.fetchrow('SELECT * FROM l24_maintenance_assessments WHERE order_id=$1', order['id'])


async def physical_receipt(tx, order):
    return await tx.fetchrow('SELECT * FROM l24_maintenance_assessment_receipts WHERE order_id=$1', order['id'])


def receipt_view(order, actor, row):
    return {'actor_id': str(actor), 'organization_id': str(order['organization_id']), 'order_id': str(order['id']),
            'watch_id': str(order['watch_id']), 'watch_revision': row['watch_revision'], 'receipt_id': str(row['receipt_id']),
            'receipt_revision': row['receipt_revision'], 'incident_revision': row['incident_revision'],
            'received_at': row['received_at'].isoformat(), 'current': True}


async def verify_confirmation(tx, order, source, *, require_checkout_approval=False):
    retained = await assessment(tx, order)
    if retained is None:
        return
    if source is None or source.transport is None:
        raise ConnectionError('maintenance_confirmation_unavailable')
    watch = await lock_watch(tx, order['watch_id'])
    proof = await physical_receipt(tx, order)
    if (not proof or watch['source_id'] != order['id'] or watch['status'] != 'reserved'
            or watch['revision'] != proof['watch_revision'] or await tx.fetchval(
                'SELECT 1 FROM l24_assessment_handoffs WHERE order_id=$1', order['id'])
            or await tx.fetchval('SELECT 1 FROM l24_custody_records WHERE order_id=$1', str(order['id']))
            or await dispute_held(tx, order['id'])):
        raise PermissionError('maintenance_receipt_required')
    approved = None
    if require_checkout_approval:
        approved = await tx.fetchrow('SELECT receipt_id,confirmation FROM l24_assessment_checkout_approvals WHERE order_id=$1',
                                     order['id'])
        if not approved or approved['receipt_id'] != proof['receipt_id']:
            raise PermissionError('assessment_checkout_approval_required')
    await transaction_deadline(tx)
    response = await source.transport.request_json('service-operations', 'GET',
        f'/internal/v1/maintenance/requests/{retained["request_id"]}/watch-confirmation', params={
            'organization_id': str(order['organization_id']), 'watch_id': str(order['watch_id']), 'order_id': str(order['id']),
        })
    try:
        confirmation = Confirmation.model_validate(response)
    except ValidationError:
        raise ConnectionError('maintenance_confirmation_invalid') from None
    if ((confirmation.request_id, confirmation.request_revision, confirmation.organization_id, confirmation.order_id,
         confirmation.watch_id, confirmation.watch_revision, confirmation.custody_receipt_id,
         confirmation.custody_receipt_revision, confirmation.incident_revision) != (
        retained['request_id'], retained['request_revision'], order['organization_id'], order['id'], order['watch_id'],
        watch['revision'], proof['receipt_id'], proof['receipt_revision'], proof['incident_revision'],
    ) or confirmation.state != 'confirmed' or confirmation.recorded_at < proof['received_at']):
        raise PermissionError('maintenance_confirmation_changed')
    if approved is not None:
        try:
            original = Confirmation.model_validate(decoded(approved['confirmation']))
        except ValidationError:
            raise ConnectionError('assessment_checkout_unavailable') from None
        if original != confirmation:
            raise PermissionError('maintenance_confirmation_changed')
    offer = await accepted_offer(tx, source, decoded(retained['command']), order['buyer_id'])
    quote = await tx.fetchrow('SELECT quote_revision,snapshot FROM l13_order_quotes WHERE order_id=$1', order['id'])
    if quote is None or (offer.offer_revision, offer.amount_minor, offer.policy_revision) != (
        quote['quote_revision'], order['total_minor'], decoded(quote['snapshot']).get('policy_revision'),
    ):
        raise PermissionError('assessment_offer_changed')
    return confirmation
