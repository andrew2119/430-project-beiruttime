"""Authority read used to qualify a current brand assessment."""
from typing import Literal
from uuid import UUID
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool, StrictInt

class AuthorityFields(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)


class OptionSnapshot(AuthorityFields):
    dimension: Literal['color_finish', 'material_grade', 'movement', 'dial_hands_markers', 'finishing_package']
    option_id: UUID
    option_revision: StrictInt = Field(ge=1)


class AssessmentAuthority(AuthorityFields):
    actor_id: UUID
    organization_id: UUID
    subject_id: UUID
    brand_id: UUID
    watch_id: UUID
    buyer_id: UUID
    approver_id: UUID
    quality_reviewer_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    request_revision: StrictInt = Field(ge=1)
    capability_revision: StrictInt = Field(ge=1)
    assignment_revision: StrictInt = Field(ge=1)
    request_state: str = Field(min_length=1, max_length=40)
    base_id: str = Field(min_length=1, max_length=100)
    caliber_id: str = Field(min_length=1, max_length=100)
    option_snapshots: list[OptionSnapshot] = Field(min_length=5, max_length=5)
    active: StrictBool
    technical: StrictBool
    official_brand: StrictBool
    qualified: StrictBool
    assignment_current: StrictBool
    approval_assignment_current: StrictBool
    checked_at: AwareDatetime
    valid_until: AwareDatetime


class ReplacementEligibility(AssessmentAuthority):
    source_assignee_id: UUID
    source_assignment_current: StrictBool


class ResponsibleOperator(AuthorityFields):
    actor_id: UUID
    organization_id: UUID
    active: StrictBool
