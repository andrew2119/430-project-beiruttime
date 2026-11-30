"""Bounded owner-private input contracts; no cap field is ever projected here."""
from typing import Literal
from uuid import UUID
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator, field_validator


class Record(BaseModel):
    model_config = ConfigDict(extra='forbid')


class Band(Record):
    from_minor: int = Field(strict=True, ge=0, le=9_000_000_000_000_000)
    step_minor: int = Field(strict=True, ge=1, le=9_000_000_000_000_000)


class Bid(Record):
    """Exact Auction own-bids v1; my_status is NOT the Auction lifecycle."""
    id: UUID
    auction_id: UUID
    listing_id: UUID
    buyer_id: UUID
    currency: Literal['USD', 'LBP']
    opening_minor: int = Field(strict=True, ge=1, le=9_000_000_000_000_000)
    current_minor: int = Field(strict=True, ge=0, le=9_000_000_000_000_000)
    current_price_minor: int = Field(strict=True, ge=0, le=9_000_000_000_000_000)
    next_minimum_minor: int = Field(strict=True, ge=1, le=9_000_000_000_000_000)
    increment_bands: list[Band] = Field(min_length=1, max_length=20)
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    server_time: AwareDatetime
    revision: int = Field(strict=True, ge=1)
    accepted_sequence: int = Field(strict=True, ge=0)
    rules_version: str = Field(min_length=1, max_length=80)
    extension_policy: str = Field(min_length=1, max_length=80)
    high_value_minor: int = Field(strict=True, ge=0, le=9_000_000_000_000_000)
    reserve_set: bool = Field(strict=True)
    leader: str | None = Field(max_length=100)
    status: Literal['live', 'scheduled', 'ended']
    my_status: Literal['leading', 'outbid']
    next_action: Literal['review_bid', 'auction_ended']

    @model_validator(mode='after')
    def consistent(self):
        if self.id != self.auction_id or self.current_minor != self.current_price_minor:
            raise ValueError('Inconsistent auction projection')
        if (self.status == 'ended') != (self.next_action == 'auction_ended'):
            raise ValueError('Inconsistent auction action')
        return self


class Bids(Record):
    items: list[Bid] = Field(max_length=100)
    next_cursor: UUID | None = None


class Reservation(Record):
    """Frozen Orders allocation v1 buyer-only reservation projection."""
    reservation_id: UUID
    listing_id: UUID
    buyer_id: UUID
    state: Literal['awaiting_payment']
    total_minor: int = Field(strict=True, ge=0, le=9_000_000_000_000_000)
    currency: Literal['USD', 'LBP']
    revision: int = Field(strict=True, ge=1)
    expires_at: AwareDatetime
    is_demo: bool = Field(strict=True)


class Reservations(Record):
    items: list[Reservation] = Field(max_length=100)
    next_cursor: UUID | None = None


class CurrentBid(Record):
    is_demo: bool = Field(strict=True)
    auction_id: UUID
    listing_id: UUID
    buyer_id: UUID
    status: Literal['leading', 'outbid']
    lifecycle: Literal['scheduled', 'live']
    current_price_minor: int = Field(strict=True, ge=0, le=9_000_000_000_000_000)
    currency: Literal['USD']
    revision: int = Field(strict=True, ge=1)
    starts_at: AwareDatetime
    ends_at: AwareDatetime


    @field_validator('starts_at', 'ends_at')
    @classmethod
    def utc_time(cls, value):
        if value.utcoffset().total_seconds() != 0:
            raise ValueError('invalid_instant')
        return value


class CurrentBids(Record):
    items: list[CurrentBid] = Field(max_length=100)
    total: int = Field(strict=True, ge=0)
    next_cursor: str | None = Field(default=None, max_length=200)


class CurrentResult(Record):
    is_demo: bool = Field(strict=True)
    auction_id: UUID
    watch_id: UUID
    listing_id: UUID
    buyer_id: UUID
    revision: int = Field(strict=True, ge=1)
    state: Literal['won', 'lost', 'no_sale', 'unpaid', 'released']
    currency: Literal['USD']
    final_minor: int | None = Field(ge=1, le=9_000_000_000_000_000, strict=True)
    ended_at: AwareDatetime
    order_id: UUID | None
    completed_sale: bool = Field(strict=True)
    next_action: Literal['view_auction', 'review_order', 'contact_support']

    @field_validator('ended_at')
    @classmethod
    def utc_time(cls, value):
        if value.utcoffset().total_seconds() != 0:
            raise ValueError('invalid_instant')
        return value

    @model_validator(mode='after')
    def truthful(self):
        if self.state in ('won', 'lost', 'unpaid', 'released') and self.final_minor is None:
            raise ValueError('missing_final_amount')
        if self.completed_sale != (self.state == 'released'):
            raise ValueError('invalid_completion')
        if self.state in ('lost', 'no_sale') and self.order_id is not None:
            raise ValueError('private_order')
        if self.state in ('unpaid', 'released') and self.order_id is None:
            raise ValueError('missing_order')
        return self


class CurrentResults(Record):
    schema_version: Literal[2]
    state: Literal['available']
    items: list[CurrentResult] = Field(max_length=100)
    total: int = Field(strict=True, ge=0)
    next_cursor: str | None = Field(default=None, max_length=200)
