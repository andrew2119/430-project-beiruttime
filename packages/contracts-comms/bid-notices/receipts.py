"""Recipient-private binding between source admission and durable Inbox."""
from typing import Literal
from uuid import UUID
from pydantic import AwareDatetime, Field, StrictInt, model_validator
from bt_contracts_core.models import Contract


class BidNoticeReceipt(Contract):
    event_id: UUID
    notice_id: UUID
    auction_id: UUID
    sequence: StrictInt = Field(ge=1)
    revision: StrictInt = Field(ge=1)
    kind: Literal['bid_accepted', 'outbid']
    inbox_id: UUID | None
    available_at: AwareDatetime | None

    @model_validator(mode='after')
    def availability_binding(self):
        if (self.inbox_id is None) != (self.available_at is None):
            raise ValueError('Inbox identifier and availability must be present together')
        return self
