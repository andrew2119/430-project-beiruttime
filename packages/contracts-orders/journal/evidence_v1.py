"""Exact selection for current operation provenance verification."""

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt


class OperationBinding(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)

    operation_id: UUID
    operation_revision: StrictInt = Field(ge=1)
    custody_operation_id: str
    custody_revision: StrictInt = Field(ge=1)


class EvidenceSelection(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)

    order_id: UUID
    order_revision: StrictInt = Field(ge=1)
    current_custody_operation_id: str
    current_custody_revision: StrictInt = Field(ge=1)
    operations: tuple[OperationBinding, ...] = Field(min_length=1, max_length=100)
