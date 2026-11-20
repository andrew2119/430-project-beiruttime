"""Current follow-up and operation lookup contracts."""
from datetime import datetime
from typing import Literal
from uuid import UUID
from pydantic import Field, field_validator
from bt_contracts_core.models import Contract
from .v1 import Appeal


class FollowUp(Appeal):
    next_action: str = Field(min_length=3, max_length=1000)


    @field_validator('next_action')
    @classmethod
    def meaningful_action(cls,value):
        if len(value.strip())<3:
            raise ValueError('Next action is required')
        return value.strip()


class OperationResult(Contract):
    schema_version: Literal['trust.moderation.v2'] = 'trust.moderation.v2'
    operation_id: str
    id: UUID
    status: Literal['open','assigned','decided','appealed'] | None = None
    delivery: Literal['pending','acknowledged'] | None = None
    preserve_transaction_duties: Literal[True] | None = None
    assignment: Literal['awaiting_independent_reviewer'] | None = None
    responsible_operator: UUID | None = None
    next_action: str | None = None
    actor_id: UUID
    subject_id: UUID
    watch_id: UUID | None = None
    organization_id: UUID | None = None
    expected_revision: int = Field(ge=0)
    state: str
    revision: int = Field(ge=1)
    pending_reason: str | None = None
    next_actor: UUID | None = None
    next_review_at: datetime | None = None


class ApplicationReceipt(Contract):
    schema_version: Literal['trust.moderation.application.v2']
    event_id: UUID
    decision_revision: int = Field(ge=1)
    target_kind: Literal['listing','user','message']
    target_id: UUID
    action: Literal['warn','hide','suspend','reinstate','dismiss']
    preserve_transaction_duties: Literal[True]
