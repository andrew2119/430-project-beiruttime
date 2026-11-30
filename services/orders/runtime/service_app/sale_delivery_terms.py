"""Native buyer-approved delivery terms and separately authorized physical return."""

from typing import Literal
from uuid import UUID

from bt_contracts_core.models import Contract
from pydantic import Field, StrictBool, StrictInt, StringConstraints
from typing import Annotated

from .cancellation_decisions import return_instruction
from .orders_kernel import decoded
from .source_policy import CustodyTerms, ReturnApproval


class Listing(Contract):
    listing_id: UUID
    watch_id: UUID
    revision: StrictInt = Field(ge=1)
    condition: str = Field(min_length=1, max_length=1000)
    accessories: tuple[str, ...] = Field(max_length=50)
    seller_return_address: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000)] | None = None


class DeliveryTerms(Contract):
    operation_id: UUID
    order_id: UUID
    watch_id: UUID
    listing_id: UUID
    listing_revision: StrictInt = Field(ge=1)
    quote_id: UUID
    quote_revision: StrictInt = Field(ge=1)
    policy_revision: StrictInt = Field(ge=1)
    authorized_recipient: UUID
    address: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000)]
    accepted_window_hours: StrictInt = Field(ge=72, le=8760)


class ExpertDestination(Contract):
    operation_id: UUID
    order_id: UUID
    watch_id: UUID
    assignment_revision: StrictInt = Field(ge=1)
    address: Annotated[str, StringConstraints(strip_whitespace=True,min_length=3,max_length=1000)]


class IncidentResolution(Contract):
    recipient: UUID
    incident_resolved_revision: StrictInt = Field(ge=1)


async def expert_address(tx, order, qualification):
    if qualification.expert_id is None or qualification.assignment_revision is None:
        raise ConnectionError('expert_destination_unavailable')
    address = await tx.fetchval('''SELECT address FROM l24_expert_intake_destinations
        WHERE order_id=$1 AND watch_id=$2 AND expert_id=$3 AND assignment_revision=$4''',
        order['order_id'],order['watch_id'],qualification.expert_id,qualification.assignment_revision)
    if address is None:
        raise ConnectionError('expert_destination_unavailable')
    return address


class ReturnInstruction(Contract):
    operation_id: UUID
    revision: StrictInt = Field(ge=1)
    recipient_id: UUID
    recipient_party: Literal['buyer','seller']


async def required_terms_missing(tx, order):
    return (order.get('delivery_terms_required') is True and order.get('order_kind') == 'sale'
            and not await tx.fetchval('SELECT 1 FROM l24_sale_delivery_terms WHERE order_id=$1', order['id']))


async def resolve(source, tx, request, qualification, *, proof_access=False, inspection=None):
    if source.implementation is not None:
        return await source.read('sale_custody_terms', CustodyTerms, tx, request, binding=request)
    order = request['order_authority']
    row = await tx.fetchrow('SELECT * FROM l24_sale_delivery_terms WHERE order_id=$1', order['order_id'])
    if row is None:
        raise ConnectionError('sale_delivery_terms_unavailable')
    terms = DeliveryTerms.model_validate(decoded(row['command']))
    listing = Listing.model_validate(decoded(row['accepted_listing']))
    if ((terms.watch_id, terms.quote_id, terms.quote_revision, terms.policy_revision, terms.authorized_recipient) != (
         order['watch_id'], order['quote_id'], order['quote_revision'], order['policy_revision'], order['buyer_id'])
            or row['buyer_id'] != order['buyer_id'] or terms.listing_id != listing.listing_id
            or terms.listing_revision != listing.revision or listing.watch_id != order['watch_id']):
        raise PermissionError('sale_delivery_terms_changed')
    expected = {'listing': listing.model_dump(mode='json', exclude_none=True), 'purpose': 'retained_delivery_terms'}
    if request.get('required_through') is not None:
        expected['required_through'] = request['required_through']
    checked = await source.read('sale_listing_claim', Listing, tx, expected, binding=expected)
    if listing != checked:
        raise ConnectionError('accepted_listing_unverified')
    actor = qualification.actor_id
    buyer, seller, operator = order['buyer_id'], order['seller_id'], qualification.operator_id
    expert = qualification.expert_id
    actions = []
    if actor == buyer:
        actions = ['buyer_receipt', 'incident', 'miss_pickup']
    elif actor == expert:
        actions = ['expert_receipt', 'dispatch', 'ready', 'incident']
    elif actor == seller or (qualification.organization_id == order['organization_id'] and order['organization_id'] is not None):
        actions = ['prepare','dispatch','ready','return_receipt','incident']
    if actor == operator:
        actions = ['prepare','dispatch','ready','expert_receipt','buyer_receipt','return_receipt','incident','miss_pickup','resolve_incident']
    handoff = request.get('handoff') or {}
    action = handoff.get('action') if isinstance(handoff, dict) else handoff.action
    target, address, approval, incident = buyer, terms.address, None, None
    if action == 'expert_receipt' and not proof_access:
        if actor != expert or expert in (None,buyer,seller):
            raise PermissionError('expert_destination_denied')
        target, address = expert, await expert_address(tx,order,qualification)
    if not proof_access and action in ('return_receipt','resolve_incident'):
        trust_binding = {'order_authority': order, 'context': request['context'], 'handoff': request['handoff'],
                         'qualification': qualification, 'delivery_terms_revision': row['source_revision']}
        if request.get('required_through') is not None:
            trust_binding['required_through'] = request['required_through']
        if action == 'return_receipt':
            cancellation = await return_instruction(tx,order['order_id'])
            if cancellation is not None and not (order['seller_kind'] == 'private' and getattr(inspection, 'inspection', None) == 'failed'):
                instruction = ReturnInstruction(operation_id=cancellation['instruction_id'],revision=cancellation['instruction_revision'],
                                                recipient_id=cancellation['recipient_id'],recipient_party='seller')
            else:
                raw = await source.transport.read(tx, 'trust', 'sale_physical_destination', trust_binding)
                instruction = ReturnInstruction.model_validate(raw)
            target, address = ((buyer, terms.address) if instruction.recipient_party == 'buyer'
                               else (seller, listing.seller_return_address))
            if instruction.recipient_id != target or address is None:
                raise ConnectionError('accepted_return_address_unavailable')
            if order['seller_kind']=='private' and getattr(inspection,'inspection',None)=='failed':
                accepted = decoded(await tx.fetchval('SELECT receipt FROM l24_inspection_return_dispositions WHERE order_id=$1',
                                                     order['order_id']))
                if not accepted or (accepted['operation_id'],accepted['revision'],accepted['recipient'],
                        accepted['inspection_revision']) != (str(instruction.operation_id),instruction.revision,
                        str(target),inspection.inspection_revision):
                    raise ConnectionError('inspection_return_instruction_unverified')
            approval = ReturnApproval(operation_id=str(instruction.operation_id),revision=instruction.revision,recipient=str(target))
        else:
            raw = await source.transport.read(tx, 'trust', 'sale_custody_incident_resolution', trust_binding)
            proof = IncidentResolution.model_validate(raw)
            custody = order['custody'] or {}
            if (proof.incident_resolved_revision != custody.get('incident_revision')
                    or str(proof.recipient) != custody.get('custodian')):
                raise PermissionError('incident_resolution_changed')
            incident = proof.incident_resolved_revision
    return CustodyTerms(source_revision=row['source_revision'], recipients=[target], accessories=listing.accessories,
                        condition=listing.condition, address=address, accepted_window_hours=terms.accepted_window_hours,
                        permitted_actions=actions, return_instruction=approval is not None, approved_return=approval,
                        incident_resolved_revision=incident)
