"""Fenced remote policy facts, never complete Orders views."""

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from bt_contracts_core.models import Contract
from pydantic import AwareDatetime, Field, StrictBool, StrictInt


class Qualification(Contract):
    actor_id: UUID
    organization_id: UUID | None
    actor_is_currently_qualified: StrictBool
    qualified_through: AwareDatetime
    operator_id: UUID
    expert_id: UUID | None
    assignment_revision: StrictInt | None = Field(ge=1)
    proof_revision: StrictInt | None = Field(ge=1)


class InspectionFact(Contract):
    inspection: Literal['missing','passed','failed','inconclusive']
    inspection_current: StrictBool
    inspection_revision: StrictInt | None = Field(ge=1)


class CustodyPolicy(InspectionFact):
    approved_proof_operation: str | None = None
    approved_proof_digest: str | None = Field(default=None, pattern=r'^[a-f0-9]{64}$')


class CollectionPolicy(Contract):
    permitted: Literal[True]
    inspection_failed: Literal[True]
    permitted_refund_minor: Literal[0]


class FailedRefundPolicy(Contract):
    permitted: Literal[True]
    inspection_failed: Literal[True]
    permitted_refund_minor: StrictInt = Field(ge=1)


class ReviewedRefundPolicy(Contract):
    permitted: Literal[True]
    inspection_failed: Literal[False]
    permitted_refund_minor: StrictInt = Field(ge=1)


class SaleReleasePolicy(Contract):
    permitted: Literal[True]
    inspection_failed: Literal[False]
    permitted_refund_minor: Literal[0]
    private_inspection_satisfied: StrictBool


class ChargesPolicy(Contract):
    operation_id: UUID
    order_id: UUID
    accepted_quote_id: UUID
    accepted_quote_revision: StrictInt = Field(ge=1)
    reasoned_decision_id: UUID
    transport_minor: StrictInt = Field(ge=0)
    tax_minor: StrictInt = Field(ge=0)
    disposition: Literal['settle_as_charged','refund_in_remedy']

    def authorizes(self,movement,money):
        return (self.disposition=='settle_as_charged' and (
            self.operation_id,self.order_id,self.accepted_quote_id,self.accepted_quote_revision,self.transport_minor,self.tax_minor
        )==(movement.operation_id,movement.order_id,movement.quote_id,movement.quote_revision,money.shipping_minor,money.tax_minor))


class BusinessAssurance(Contract):
    assurance_current: StrictBool


class JobReleasePolicy(Contract):
    quality_current: StrictBool
    quality_pass: StrictBool
    quality_actual_tests: StrictBool
    quality_fit_checked: StrictBool
    quality_returned_parts_checked: StrictBool
    assessor_id: UUID
    approver_id: UUID
    quality_reviewer_id: UUID
    responsible_operator_id: UUID
    responsibility_revision: StrictInt = Field(ge=1)
    work_held: StrictBool


@dataclass(frozen=True)
class ReturnApproval:
    operation_id: str = Field(min_length=1, max_length=100)
    revision: StrictInt = Field(ge=1)
    recipient: str = Field(min_length=1, max_length=1000)


class CustodyTerms(Contract):
    """Accepted delivery terms and current action assignment from their owning source."""

    source_revision: StrictInt = Field(ge=1)
    recipients: tuple[UUID, ...] = Field(max_length=20)
    accessories: tuple[str, ...] = Field(max_length=50)
    condition: str = Field(min_length=1, max_length=1000)
    address: str = Field(min_length=1, max_length=1000)
    accepted_window_hours: StrictInt = Field(ge=72, le=8760)
    permitted_actions: tuple[Literal['prepare','dispatch','ready','expert_receipt','buyer_receipt',
                                    'return_receipt','incident','miss_pickup','resolve_incident'], ...] = Field(max_length=9)
    return_instruction: StrictBool = False
    approved_return: ReturnApproval | None = None
    incident_resolved_revision: StrictInt | None = Field(default=None, ge=1)


class JobCustodyPolicy(Contract):
    source_revision: StrictInt = Field(ge=1)
    permitted_actions: tuple[Literal['prepare','dispatch','ready','job_intake','buyer_receipt','return_receipt',
                                    'incident','miss_pickup','resolve_incident'], ...] = Field(max_length=9)
    operator_id: UUID
    intake_recipient: UUID | None
    recipients: tuple[UUID, ...] = Field(max_length=20)
    accessories: tuple[str, ...] = Field(max_length=50)
    condition: str = Field(min_length=1, max_length=1000)
    address: str = Field(min_length=1, max_length=1000)
    accepted_window_hours: StrictInt = Field(ge=168, le=8760)
    approved_proof_operation: str | None = None
    approved_proof_digest: str | None = Field(default=None, pattern=r'^[a-f0-9]{64}$')
    quality_current_pass: StrictBool = False
    quality_revision: StrictInt | None = Field(default=None, ge=1)
    quality_reviewer_id: UUID | None = None
    assessor_id: UUID | None = None
    approver_id: UUID | None = None
    approved_return: ReturnApproval | None = None
    incident_resolved_revision: StrictInt | None = Field(default=None, ge=1)


def job_facts(locked, policy, facts_type, *, carried=None, customization=None, return_mode=None, unpaid_return=False):
    current = locked['custody'] or {}
    origin = carried or customization
    return facts_type(order_id=str(locked['order_id']), watch_id=str(locked['watch_id']),
        watch_revision=locked['watch_revision'], source_revision=policy.source_revision, quote_id=str(locked['quote_id']),
        quote_revision=locked['quote_revision'], policy_revision=locked['policy_revision'], route='job',
        buyer_id=str(locked['buyer_id']), seller_id=str(locked['seller_id']),
        custodian=current.get('custodian') or (origin['custodian_id'] if origin else str(locked['buyer_id'])),
        recipients=tuple(map(str,policy.recipients)),carried_custody=carried,job_return_mode=return_mode,
        customization_custody=customization,unpaid_customization_return=unpaid_return,
        accessories=policy.accessories, condition=policy.condition, address=policy.address, operator_id=str(policy.operator_id),
        permitted_actions=policy.permitted_actions, accepted_window_hours=policy.accepted_window_hours,
        job_organization_id=str(locked['organization_id']),
        intake_recipient=str(policy.intake_recipient) if policy.intake_recipient else None,
        job_intake_receipt_id=current.get('job_intake_receipt_id'), approved_proof_operation=policy.approved_proof_operation,
        approved_proof_digest=policy.approved_proof_digest, quality_current_pass=policy.quality_current_pass,
        quality_revision=policy.quality_revision, quality_reviewer_id=str(policy.quality_reviewer_id) if policy.quality_reviewer_id else None,
        assessor_id=str(policy.assessor_id) if policy.assessor_id else None,
        approver_id=str(policy.approver_id) if policy.approver_id else None,
        incident_resolved_revision=policy.incident_resolved_revision, work_held=locked['work_held'],
        approved_return=policy.approved_return)


def sale_facts(locked, qualification, terms, result, *, assurance=None, facts_type):
    custody = locked['custody'] or {}
    expert = locked['original_expert_receipt'] or {}
    route = locked['seller_kind']
    if route == 'private' and terms.accepted_window_hours < 72 or route != 'private' and terms.accepted_window_hours < 168:
        raise ConnectionError('custody_window_unavailable')
    expert_id = qualification.expert_id
    return facts_type(
        order_id=str(locked['order_id']), watch_id=str(locked['watch_id']), watch_revision=locked['watch_revision'],
        source_revision=terms.source_revision, quote_id=str(locked['quote_id']), quote_revision=locked['quote_revision'],
        policy_revision=locked['policy_revision'], route=route, buyer_id=str(locked['buyer_id']), seller_id=str(locked['seller_id']),
        custodian=custody.get('custodian') or str(locked['seller_id']), recipients=tuple(map(str, terms.recipients)),
        accessories=terms.accessories, condition=terms.condition, address=terms.address, operator_id=str(qualification.operator_id),
        permitted_actions=terms.permitted_actions, accepted_window_hours=terms.accepted_window_hours,
        expert_id=str(expert_id) if expert_id else None,
        expert_independent=expert_id is not None and expert_id not in (locked['buyer_id'], locked['seller_id']),
        expert_receipt_id=expert.get('receipt_id'), assignment_revision=qualification.assignment_revision,
        inspection=result.inspection, inspection_current=result.inspection_current, inspection_revision=result.inspection_revision,
        approved_proof_operation=result.approved_proof_operation, approved_proof_digest=result.approved_proof_digest,
        business_assurance_current=bool(assurance and assurance.assurance_current),
        return_instruction=terms.return_instruction, incident_resolved_revision=terms.incident_resolved_revision,
        approved_return=terms.approved_return,
    )
