"""Private dispute commands. All money is retained USD principal in cents."""
from datetime import datetime, timedelta
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator


class Contract(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)


class Evidence(Contract):
    reference: str = Field(pattern=r'^[a-zA-Z0-9_-]{8,128}$')
    sha256: str = Field(pattern=r'^[a-f0-9]{64}$')
    size: StrictInt = Field(ge=1, le=5_000_000)
    media_type: Literal['image/jpeg', 'image/png', 'application/pdf']


class Command(Contract):
    schema_version: Literal['disputes.v1'] = 'disputes.v1'
    operation_id: str = Field(pattern=r'^[a-zA-Z0-9_-]{8,128}$')
    subject_id: str = Field(pattern=r'^[a-zA-Z0-9_-]{1,128}$')
    organization_id: str | None = Field(default=None, max_length=128)
    expected_revision: StrictInt = Field(ge=0, le=2_147_483_647)
    source_revision: StrictInt = Field(ge=1)
    assignment_revision: StrictInt = Field(ge=0)
    kind: Literal['open', 'respond', 'refund', 'release']
    reason: str = Field(min_length=3, max_length=4000)
    evidence: tuple[Evidence, ...] = Field(default=(), max_length=5)
    amount_minor: StrictInt = Field(default=0, ge=0, le=9_007_199_254_740_991)

    @field_validator('reason')
    @classmethod
    def reason_required(cls, value):
        if len(value.strip()) < 3:
            raise ValueError('reason_required')
        return value.strip()


class Result(Contract):
    schema_version: Literal['disputes.v1'] = 'disputes.v1'
    operation_id: str
    subject_id: str
    watch_id: str
    actor_id: str
    organization_id: str | None
    expected_revision: int
    state: Literal['hold_pending', 'open', 'responded', 'refund_pending', 'release_pending', 'refunded', 'released', 'denied']
    revision: int
    pending_reason: str | None
    next_actor: str
    next_action: str
    next_review_at: datetime
    closing_at: datetime
    financial_operation_id: str | None
    amount_minor: int
    currency: Literal['USD'] = 'USD'


Identifier = str
ID = Field(pattern=r'^[a-zA-Z0-9_-]{1,128}$')
Minor = Field(ge=0, le=9_007_199_254_740_991)


class OrdersSource(Contract):
    """What Orders answers for one order, for the signed-in caller (GET /internal/v1/disputes/{order_id}/source)."""
    subject_id: str = ID
    watch_id: str = ID
    listing_id: str | None = Field(default=None, max_length=128)
    # Orders holds no titles; the screen reads the title from the catalog by listing_id.
    watch_title: str | None = Field(default=None, min_length=1, max_length=200)
    buyer_id: str = ID
    seller_id: str = ID
    organization_id: str | None = Field(default=None, max_length=128)
    kind: Literal['private_watch', 'business_watch']
    revision: StrictInt = Field(ge=1)
    receipt_id: str | None = Field(default=None, max_length=128)
    received_at: datetime | None
    quote_id: str = ID
    quote_revision: StrictInt = Field(ge=1)
    policy_revision: StrictInt = Field(ge=1)
    payment_revision: StrictInt = Field(ge=1)
    principal_minor: StrictInt = Minor
    buyer_fee_minor: StrictInt = Minor
    business_fee_minor: StrictInt = Minor
    recipient_id: str = ID
    paid_held: bool
    hold_state: Literal['none', 'held', 'refund_reserved', 'refunded', 'released']
    # The order's accepted dispute window; Trust never applies less than 72 h private or 168 h business.
    window_hours: StrictInt | None = Field(default=None, ge=1, le=2160)

    @field_validator('received_at')
    @classmethod
    def utc(cls, value):
        if value is not None and (value.tzinfo is None or value.utcoffset() != timedelta(0)):
            raise ValueError('utc_required')
        return value


class OrderChoice(Contract):
    """One order the caller may open or follow a dispute on (the /disputes order picker)."""
    subject_id: str = ID
    watch_id: str = ID
    listing_id: str | None = Field(default=None, max_length=128)
    # Orders holds no titles; the screen reads the title from the catalog by listing_id.
    watch_title: str | None = Field(default=None, min_length=1, max_length=200)
    role: Literal['buyer', 'seller']
    # Set only when the caller reaches the order through its business; commands then select it.
    organization_id: str | None = Field(default=None, max_length=128)
    kind: Literal['private_watch', 'business_watch']
    principal_minor: StrictInt = Minor
    received_at: datetime | None
    closing_at: datetime | None


class OrderChoices(Contract):
    items: tuple[OrderChoice, ...] = Field(max_length=50)
    next_offset: StrictInt | None = Field(default=None, ge=0)


class ApplyAnswer(Contract):
    """Orders' answer to POST /internal/v1/disputes/{order_id}/apply."""
    financial_operation_id: str = Field(pattern=r'^[a-zA-Z0-9_-]{8,160}$')
    binding_hash: str = Field(pattern=r'^[a-f0-9]{64}$')
    state: Literal['confirmed', 'pending', 'denied']


class CaseSummary(Contract):
    subject_id: str
    watch_id: str
    listing_id: str | None = None
    watch_title: str | None = None
    role: Literal['buyer', 'seller', 'responder', 'reviewer']
    state: Literal['hold_pending', 'open', 'responded', 'refund_pending', 'release_pending', 'refunded', 'released', 'denied']
    revision: int
    reviewer_assigned: bool
    amount_minor: int
    principal_minor: int
    closing_at: datetime
    updated_at: datetime


class Cases(Contract):
    schema_version: Literal['disputes.v1'] = 'disputes.v1'
    items: tuple[CaseSummary, ...] = Field(max_length=50)
    next_offset: StrictInt | None = Field(default=None, ge=0)
