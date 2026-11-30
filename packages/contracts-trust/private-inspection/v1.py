"""Versioned private-watch inspection boundary. No evidence bytes cross this boundary."""
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

Revision = Annotated[StrictInt, Field(ge=1, le=2147483647)]
Minor = Annotated[StrictInt, Field(ge=0, le=9007199254740991)]


class Model(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)


class Binding(Model):
    subject_id: UUID
    watch_id: UUID
    watch_revision: Revision
    actor_id: UUID
    organization_id: UUID | None
    assignment_revision: Revision
    quote_id: UUID
    quote_revision: Revision
    policy_revision: Revision
    source_revision: Revision


class Check(Model):
    item: Literal['identity', 'movement', 'case', 'provenance']
    verdict: Literal['passed', 'failed', 'inconclusive']


class Submit(Binding):
    schema_version: Literal['private-inspection.v1']
    operation_id: UUID
    expected_revision: Annotated[StrictInt, Field(ge=0, le=2147483646)]
    custody_receipt_id: UUID
    checklist_revision: Revision
    checklist: Annotated[tuple[Check, ...], Field(min_length=4, max_length=4)]
    evidence_refs: Annotated[tuple[UUID, ...], Field(min_length=1, max_length=12)]
    result: Literal['passed', 'failed', 'inconclusive']
    reason: Annotated[str, Field(min_length=1, max_length=2000)]


class Receipt(Binding):
    schema_version: Literal['private-inspection.v1']
    operation_id: UUID
    expected_revision: Annotated[StrictInt, Field(ge=0)]
    state: Literal['passed', 'failed', 'inconclusive']
    revision: Revision
    result_revision: Revision
    custody_receipt_id: UUID
    checklist_revision: Revision
    payment_operation_id: UUID
    payment_revision: Revision
    proof_revision: Revision
    recorded_at: datetime
    pending_reason: str | None
    next_actor: str | None
    next_review_at: datetime | None


class CurrentResult(Receipt):
    inspection_prerequisite_passed: StrictBool
    buyer_handover_blocked: StrictBool
    seller_payout_blocked: StrictBool
    seller_charge_required: StrictBool
    buyer_watch_price_refund_ready: StrictBool
    refundable_watch_price_minor: Minor
    refundable_fee_minor: Literal[0]
    currency: Literal['USD']
    charge_operation_id: UUID | None
    charge_amount_minor: Minor
    private_publication_restricted: StrictBool
    return_blocked: StrictBool


class Source(Binding):
    """Current provider facts, never a browser claim or a cached projection."""
    order_id: UUID
    seller_id: UUID
    buyer_id: UUID
    expert_id: UUID
    expert_independent: StrictBool
    authorized: StrictBool
    seller_kind: Literal['private', 'dealer', 'brand']
    commitment_current: StrictBool
    payment_state: Literal['paid_held', 'pending', 'unpaid']
    payment_operation_id: UUID
    payment_revision: Revision
    custody_receipt_id: UUID
    custody_watch_revision: Revision
    custody_to_actor: UUID
    authorized_recipient: UUID
    received_at: datetime
    custody_current: StrictBool
    incident_open: StrictBool
    proof_revision: Revision
    checklist_revision: Revision
    evidence_refs: Annotated[tuple[UUID, ...], Field(max_length=12)]
    currency: Literal['USD']
    price_minor: Minor
    buyer_fee_minor: Minor
    seller_commission_minor: Minor
    return_trip_minor: Minor
    return_line_accepted: StrictBool
    # Null until Orders stores a saved seller method; the return then waits for support.
    saved_simulated_method_id: UUID | None
    checked_at: datetime
    valid_until: datetime


class Evidence(Model):
    """One staged expert photo or document; bytes stay in Trust, only this reference travels."""
    reference: UUID
    sha256: Annotated[str, Field(pattern=r'^[a-f0-9]{64}$')]
    size: Annotated[StrictInt, Field(ge=1, le=5_000_000)]
    media_type: Literal['image/jpeg', 'image/png', 'application/pdf']


class OrdersSource(Model):
    """What Orders answers at GET /internal/v1/private-inspections/{subject_id}/source.

    Trust adds the actor, permission, independence, its own evidence references and checklist.
    The subject is the Orders inspection assignment. Return trip is 0 (decision 306 = 1).
    """
    subject_id: UUID
    order_id: UUID
    watch_id: UUID
    watch_revision: Revision
    assignment_revision: Revision
    quote_id: UUID
    quote_revision: Revision
    policy_revision: Revision
    source_revision: Revision
    seller_id: UUID
    buyer_id: UUID
    expert_id: UUID
    seller_kind: Literal['private', 'dealer', 'brand']
    commitment_current: StrictBool
    payment_state: Literal['paid_held', 'pending', 'unpaid']
    payment_operation_id: UUID
    payment_revision: Revision
    custody_receipt_id: UUID
    custody_watch_revision: Revision
    custody_to_actor: UUID
    authorized_recipient: UUID
    received_at: datetime
    custody_current: StrictBool
    incident_open: StrictBool
    currency: Literal['USD']
    price_minor: Minor
    buyer_fee_minor: Minor
    seller_commission_minor: Minor
    return_trip_minor: Minor
    return_line_accepted: StrictBool
    # Null until Orders stores a saved seller method; the return then waits for support.
    saved_simulated_method_id: UUID | None
    checked_at: datetime
    valid_until: datetime


class OrdersAssignment(Model):
    """One row of GET /internal/v1/private-inspections/assigned (Orders, caller is the expert)."""
    subject_id: UUID
    order_id: UUID
    watch_id: UUID
    # The page names the watch from its public listing when Orders has no title.
    listing_id: UUID | None
    watch_title: Annotated[str, Field(min_length=1, max_length=200)] | None
    custody_state: Literal['awaiting_handover', 'with_expert', 'returned']
    assigned_at: datetime


class OrdersAssignments(Model):
    items: Annotated[tuple[OrdersAssignment, ...], Field(max_length=50)]
    next_offset: Annotated[StrictInt, Field(ge=0)] | None


class AssignedItem(OrdersAssignment):
    """Trust's assigned list row: the Orders row plus the recorded result, if any."""
    state: Literal['passed', 'failed', 'inconclusive'] | None
    revision: Annotated[StrictInt, Field(ge=0)]
    evidence_count: Annotated[StrictInt, Field(ge=0, le=12)]


class Assigned(Model):
    schema_version: Literal['private-inspection.v1']
    items: Annotated[tuple[AssignedItem, ...], Field(max_length=50)]
    next_offset: Annotated[StrictInt, Field(ge=0)] | None


class PublicResult(Model):
    """Public watch-page fact at GET /v1/public/private-inspections/watches/{watch_id}. No reasons or evidence.

    Only a latest passed result is published; any other latest result reads as no result.
    """
    schema_version: Literal['private-inspection.v1']
    watch_id: UUID
    watch_revision: Revision | None
    inspection: Literal['passed', 'failed', 'inconclusive'] | None
    revision: Annotated[StrictInt, Field(ge=0)]
    recorded_at: datetime | None


class Collection(Model):
    operation_id: UUID
    watch_id: UUID
    watch_revision: Revision
    source_revision: Revision
    result_revision: Revision
    assignment_revision: Revision
    custody_receipt_id: UUID
    subject_id: UUID
    seller_id: UUID
    method_id: UUID
    currency: Literal['USD']
    amount_minor: Minor
    state: Literal['confirmed', 'pending', 'unknown', 'declined']
    custody_instruction_id: UUID | None
    checked_at: datetime
    valid_until: datetime


def utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError('utc_required')
    return value.astimezone(timezone.utc)


def fresh(checked_at: datetime, valid_until: datetime, now: datetime) -> bool:
    return utc(checked_at) <= utc(now) < utc(valid_until)
