"""The signed-in member's own data requests, version one."""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ExportCommand(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    password: str = Field(min_length=1, max_length=128, repr=False)


class DeletionCommand(ExportCommand):
    action: Literal['request', 'withdraw']


class DeletionState(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    schema_version: Literal[1] = 1
    state: Literal['none', 'requested']
    requested_at: datetime | None = None


OPERATIONS = {
    'status': 'GET /v1/data-requests',
    'deletion': 'POST /v1/data-requests/deletion',
    'export': 'POST /v1/data-requests/export',
}
