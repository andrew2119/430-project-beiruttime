"""Scoped record actions delegated to the source's durable command boundary."""
import asyncio
from typing import Literal
from uuid import UUID

from fastapi.responses import JSONResponse
from pydantic import Field, model_validator
from bt_bulkheads import Unavailable
from bt_contracts_core.errors import PublicError
from .summary import Closed, Row

OWNERS = {'bids': 'auction', 'offers': 'communications', 'questions': 'communications'}
COMMANDS = {'bids': set(), 'offers': {'decline'}, 'questions': {'reply'}}


class Record(Closed):
    schema_version: Literal[2]
    actor_id: UUID
    organization_id: UUID | None
    section: Literal['bids', 'offers', 'questions']
    row: Row
    actions: list[Literal['decline', 'reply']] = Field(max_length=1)

    @model_validator(mode='after')
    def consistent(self):
        if not set(self.actions) <= COMMANDS[self.section]:
            raise ValueError('Unsupported action')
        if self.row.state != 'ready' and self.actions:
            raise ValueError('Waiting records cannot act')
        return self


class Command(Closed):
    operation_id: UUID
    expected_revision: int = Field(strict=True, ge=1, le=9_000_000_000_000_000)
    watch_id: UUID
    action: Literal['decline', 'reply']
    text: str = Field(min_length=1, max_length=2000)


async def relay(request, section, record_id, authorize, upstreams):
    def fail(code, status):
        raise PublicError(code, 'Review the current record and retry the same action reference. / راجع السجل الحالي وأعد المحاولة بمرجع الإجراء نفسه.', status=status)

    if section not in OWNERS:
        fail('not_found', 404)
    query = request.query_params
    try:
        if set(query) - {'organization_id', 'expected_revision'} or any(len(query.getlist(key)) != 1 for key in query):
            raise ValueError()
        organization = UUID(query['organization_id']) if 'organization_id' in query else None
        revision = int(query['expected_revision'])
        if not 1 <= revision <= 9_000_000_000_000_000:
            raise ValueError()
    except (ValueError, KeyError):
        fail('invalid_query', 422)
    person = await authorize(request, organization)
    actor = person.actor.subject_id
    params = {'actor_id': str(actor), 'expected_revision': str(revision)}
    if organization:
        params['organization_id'] = str(organization)
    body = None
    if request.method == 'POST':
        # Stream bound applies even when Content-Length is absent or false.
        raw = bytearray()
        async for part in request.stream():
            raw.extend(part)
            if len(raw) > 16384:
                fail('request_too_large', 413)
        try:
            body = Command.model_validate_json(raw)
        except ValueError:
            fail('invalid_command', 422)
        if body.expected_revision != revision or body.action not in COMMANDS[section]:
            fail('stale_revision', 409)
    headers = {'Authorization': request.headers['Authorization'], 'X-Request-ID': request.state.request_id}
    if body:
        headers['Idempotency-Key'] = str(body.operation_id)
    try:
        response = await asyncio.wait_for(upstreams[OWNERS[section]].request(
            request.method, f'/internal/v2/seller-records/{section}/{record_id}',
            params=params, headers=headers, **({'json': body.model_dump(mode='json')} if body else {})), .6)
    except (TimeoutError, OSError):
        fail('source_unavailable', 503)
    if isinstance(response, Unavailable):
        fail('source_unavailable', 503)
    if response.status_code in (401, 403, 404, 409, 422):
        fail({401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'stale_revision', 422: 'invalid_command'}[response.status_code], response.status_code)
    if response.status_code != 200:
        fail('source_unavailable', 503)
    try:
        result = Record.model_validate(response.json())
        row = result.row
        if (result.actor_id != actor or result.organization_id != organization or result.section != section
                or row.id != record_id or row.organization_id != organization
                or (organization is None and row.seller_id != actor)):
            raise ValueError()
        if body:
            if row.operation_id != body.operation_id or row.watch_id != body.watch_id or row.revision < revision:
                raise ValueError()
            if row.state not in ('pending', 'held') and row.revision <= revision:
                raise ValueError()
        elif row.revision != revision:
            fail('stale_revision', 409)
    except ValueError:
        fail('source_unavailable', 503)
    return JSONResponse(result.model_dump(mode='json'), headers={'Cache-Control': 'private, no-store'})
