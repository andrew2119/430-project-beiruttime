"""Orders acknowledgement of an immutable Trust dispute hold intent."""

import hashlib
import json
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictInt, StringConstraints, model_validator

Reference = Annotated[str, StringConstraints(pattern=r'^[a-zA-Z0-9_-]{1,160}$')]
Digest = Annotated[str, StringConstraints(pattern=r'^[a-f0-9]{64}$')]
Revision = Annotated[StrictInt, Field(ge=0, le=9_007_199_254_740_991)]


class DisputeHoldBinding(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)

    subject_id: Reference
    watch_id: Reference
    buyer_id: Reference
    seller_id: Reference
    organization_id: Reference | None
    revision: Revision
    assignment_revision: Revision
    reviewer_id: Reference | None
    responsible_operator_id: Reference
    business_responders: tuple[Reference, ...]
    kind: Literal['open', 'refund', 'release']
    received_at: AwareDatetime
    receipt_id: Reference
    quote_id: Reference
    quote_revision: Revision
    policy_revision: Revision
    payment_revision: Revision
    principal_minor: Revision
    buyer_fee_minor: Revision
    business_fee_minor: Revision
    recipient_id: Reference
    ready: Literal[True]
    actor_id: Reference
    operation_id: Annotated[str, StringConstraints(pattern=r'^[a-zA-Z0-9_-]{8,128}$')]
    financial_operation_id: Reference
    closing_at: AwareDatetime
    amount_minor: Revision
    request_hash: Digest
    hold_operation_id: Reference | None
    binding_hash: Digest

    @model_validator(mode='after')
    def exact_amount(self):
        if self.kind == 'refund':
            if not 0 < self.amount_minor <= min(self.principal_minor, 18_000_000_000_000):
                raise ValueError('Refund must be positive and limited to principal')
        elif self.amount_minor:
            raise ValueError('Only a refund has a positive amount')
        return self

    @staticmethod
    def digest(raw):
        payload = {key: value for key, value in raw.items() if key != 'binding_hash'}
        return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
