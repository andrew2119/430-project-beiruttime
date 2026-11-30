"""Fail-closed private read adapters. The owner rechecks current authority."""
import asyncio
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, AwareDatetime, field_validator
from bt_runtime.app.auth import require_principal
from .routes import MaximumCommand

router = APIRouter(prefix='/v2/auctions', tags=['private-maximum'])


class OwnMaximum(BaseModel):
    model_config = ConfigDict(extra='forbid')
    schema_version: StrictInt = Field(ge=2, le=2)
    auction_id: UUID
    actor_id: UUID
    revision: StrictInt = Field(ge=1)
    amount_minor: StrictInt | None = Field(default=None, ge=1, le=9_000_000_000_000_000)
    active: StrictBool


@router.get('/{auction_id}/maximum')
async def own_maximum(request: Request, response: Response, auction_id: UUID,
                      principal=Depends(require_principal)):
    response.headers['Cache-Control'] = 'no-store'
    provider = getattr(request.app.state, 'proxy_private_v2', None)
    if provider is None:
        raise HTTPException(503)
    try:
        async with asyncio.timeout(.6):
            value = OwnMaximum.model_validate(await provider.read_current(request, auction_id))
        if str(value.actor_id) != principal.subject or value.auction_id != auction_id:
            raise HTTPException(403)
        if value.active and value.amount_minor is None:
            raise ValueError('invalid_private_maximum')
        return value
    except HTTPException:
        raise
    except (TimeoutError, ValueError):
        raise HTTPException(503) from None


class MaximumOperation(BaseModel):
    model_config = ConfigDict(extra='forbid')
    schema_version: StrictInt = Field(ge=2, le=2)
    operation_id: UUID
    actor_id: UUID
    organization_id: None
    subject_id: UUID
    watch_id: UUID
    expected_revision: StrictInt = Field(ge=1)
    revision: StrictInt = Field(ge=1)
    quote_id: UUID
    quote_revision: StrictInt = Field(ge=1)
    policy_revision: str = Field(min_length=1, max_length=100)
    state: str = Field(pattern='^(accepted|denied|stale|pending)$')
    pending_reason: str | None = Field(max_length=100)
    next_actor: UUID | None
    next_review_at: AwareDatetime | None

    @field_validator('next_review_at')
    @classmethod
    def utc_review(cls, value):
        if value is not None and value.utcoffset().total_seconds() != 0:
            raise ValueError('invalid_instant')
        return value


@router.get('/{auction_id}/maximum/operations/{operation_id}')
async def operation(request: Request, response: Response, auction_id: UUID, operation_id: UUID,
                    principal=Depends(require_principal)):
    response.headers['Cache-Control'] = 'no-store'
    provider = getattr(request.app.state, 'proxy_private_v2', None)
    if provider is None:
        raise HTTPException(503)
    try:
        async with asyncio.timeout(.6):
            value = MaximumOperation.model_validate(await provider.lookup_current(request, auction_id, operation_id))
        if (str(value.actor_id) != principal.subject or value.subject_id != auction_id
                or value.operation_id != operation_id):
            raise HTTPException(403)
        return value
    except HTTPException:
        raise
    except (TimeoutError, ValueError):
        raise HTTPException(503) from None


@router.post('/{auction_id}/maximum')
async def submit_maximum(request: Request, auction_id: UUID,
                         command: MaximumCommand,
                         principal=Depends(require_principal)):
    # The current provider owns fresh identity, quote, admission and durable receipt.
    provider = getattr(request.app.state, 'proxy_private_v2', None)
    if provider is None:
        raise HTTPException(503)
    try:
        operation_id = UUID(request.headers.get('Idempotency-Key', ''))
    except ValueError:
        raise HTTPException(422) from None
    try:
        async with asyncio.timeout(.6):
            value = MaximumOperation.model_validate(await provider.submit_current(request, auction_id, command))
        if str(value.actor_id) != principal.subject or value.subject_id != auction_id:
            raise HTTPException(403)
        if (value.operation_id != operation_id or value.expected_revision != command.expected_revision
                or value.quote_id != command.fee_quote_id):
            raise HTTPException(403)
        if value.state == 'stale':
            raise HTTPException(409)
        return dict(operation_id=str(value.operation_id), auction_id=str(auction_id),
                    revision=value.revision, code=value.state,
                    status='succeeded' if value.state == 'accepted' else value.state)
    except HTTPException:
        raise
    except (TimeoutError, ValueError):
        raise HTTPException(503) from None
