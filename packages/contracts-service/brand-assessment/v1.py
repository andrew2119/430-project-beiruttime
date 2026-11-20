from typing import Annotated, Literal
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class AssessedLine(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    id: str = Field(min_length=1, max_length=100)
    label: str = Field(min_length=1, max_length=160)
    kind: Literal['part', 'labor']
    mandatory: bool
    part_reference: str | None = Field(default=None, max_length=100)

    @field_validator('id')
    @classmethod
    def valid_uuid(cls, value: str) -> str:
        UUID(value)
        # Preserve the submitted spelling in operation digests and receipts.
        return value


class Command(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    schema_version: Literal['brand-assessment.v1']
    operation_id: str = Field(min_length=8, max_length=100)
    subject_id: str = Field(min_length=1, max_length=100)
    watch_id: str = Field(min_length=1, max_length=100)
    actor_id: str = Field(min_length=1, max_length=100)
    organization_id: str = Field(min_length=1, max_length=100)
    expected_revision: int = Field(ge=0)
    request_revision: int = Field(ge=1)
    assignment_revision: int = Field(ge=0)
    capability_revision: int = Field(ge=1)
    kind: Literal['claim', 'release', 'reassign', 'assess', 'correct']
    replacement_id: str | None = Field(default=None, max_length=100)
    feasibility: Literal['feasible', 'incompatible', 'parts_unavailable', 'manual'] | None = None
    parts: list[Annotated[str, Field(min_length=1, max_length=300)]] = Field(default_factory=list, max_length=50)
    limitations: str = Field(default='', max_length=4000)
    lead_time_basis: str = Field(default='', max_length=2000)
    lines: list[AssessedLine] = Field(default_factory=list, max_length=40)
    technical_summary: str = Field(default='', max_length=2000)
    reason: str = Field(default='', max_length=2000)

    @model_validator(mode='after')
    def unique_line_ids(self):
        if len({UUID(line.id) for line in self.lines}) != len(self.lines):
            raise ValueError('duplicate_line')
        return self
