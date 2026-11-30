"""Closed source summaries; each owner retains command authority."""
import asyncio
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, AwareDatetime, model_validator
from bt_contracts_core.errors import PublicError
from bt_bulkheads import Unavailable

SECTIONS = {'listings': 'catalog', 'bids': 'auction', 'offers': 'communications',
            'questions': 'communications', 'sales': 'orders'}
Tab = Literal['draft', 'live', 'sold', 'withdrawn']


class Closed(BaseModel):
    model_config = ConfigDict(extra='forbid')


class Row(Closed):
    id: UUID
    watch_id: UUID
    seller_id: UUID
    organization_id: UUID | None
    revision: int = Field(strict=True, ge=1, le=9_000_000_000_000_000)
    title: str = Field(min_length=1, max_length=300)
    state: Literal['ready', 'pending', 'held', 'released']
    tab: Tab
    amount_minor: int | None = Field(strict=True, ge=0, le=9_000_000_000_000_000)
    currency: Literal['USD']
    operation_id: UUID | None
    next_review_at: AwareDatetime | None
    pending_reason: Literal['source_pending', 'support_review'] | None
    next_actor: UUID | None
    is_demo: bool = Field(strict=True)

    @model_validator(mode='after')
    def consistent(self):
        if self.state in ('pending', 'held') and (self.operation_id is None or self.next_review_at is None or self.pending_reason is None or self.next_actor is None):
            raise ValueError('Pending reference required')
        if self.next_review_at is not None and self.next_review_at.utcoffset().total_seconds() != 0:
            raise ValueError('UTC required')
        if self.tab == 'sold' and self.state != 'released':
            raise ValueError('Release required')
        return self


class Summary(Closed):
    schema_version: Literal[2]
    actor_id: UUID
    organization_id: UUID | None
    items: list[Row] = Field(max_length=50)
    total: int = Field(strict=True, ge=0, le=9_000_000_000_000_000)
    next_cursor: UUID | None

    @model_validator(mode='after')
    def consistent(self):
        if self.total < len(self.items) or len({row.id for row in self.items}) != len(self.items):
            raise ValueError('Invalid summary total or duplicate')
        if self.next_cursor is not None and (not self.items or self.next_cursor != self.items[-1].id):
            raise ValueError('Invalid cursor')
        return self


async def compose(upstreams, person, token, request_id, tab, limit, cursors):
    actor, organization = person.actor.subject_id, person.actor.organization_id
    headers = {'Authorization': token, 'X-Request-ID': request_id}

    async def source(name, service):
        params = {'actor_id': str(actor), 'tab': tab, 'limit': str(limit)}
        if organization:
            params['organization_id'] = str(organization)
        if cursors.get(name):
            params['cursor'] = str(cursors[name])
        unavailable = {'state': 'unavailable', 'data': None}
        try:
            response = await asyncio.wait_for(upstreams[service].request(
                'GET', '/internal/v2/seller-summary/' + name, params=params, headers=headers), .6)
        except (TimeoutError, OSError):
            return unavailable
        if isinstance(response, Unavailable):
            return unavailable
        if response.status_code in (401, 403):
            raise PublicError('forbidden', 'Access denied. / تم رفض الوصول.', status=403)
        if response.status_code != 200:
            return unavailable
        try:
            data = Summary.model_validate(response.json())
            if data.actor_id != actor or data.organization_id != organization:
                return unavailable
            if (data.next_cursor is not None and data.next_cursor == cursors.get(name)) or (not cursors.get(name) and data.total > len(data.items) and data.next_cursor is None):
                return unavailable
            if len(data.items) > limit or any(
                row.organization_id != organization or
                (organization is None and row.seller_id != actor) or row.tab != tab or
                (name == 'sales' and row.state != 'released') for row in data.items
            ):
                return unavailable
        except ValueError:
            return unavailable
        return {'state': 'available', 'data': data.model_dump(mode='json')}

    answers = await asyncio.gather(*(source(name, service) for name, service in SECTIONS.items()))
    return {'schema_version': 2, 'actor_id': str(actor),
            'organization_id': str(organization) if organization else None,
            'as_of': datetime.now(timezone.utc).isoformat(), 'sections': dict(zip(SECTIONS, answers))}
