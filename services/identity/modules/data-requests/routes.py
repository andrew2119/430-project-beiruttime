"""Private self-service requests; source domains keep deletion authority."""
from datetime import datetime, timezone
from uuid import NAMESPACE_URL, UUID, uuid5

from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request
from starlette.responses import Response
from pydantic import Field, field_validator
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from service_app.identity import live_actor, lock_accounts

from .exports import verify_attachment
from .oversight import current_operator, take_over
from .postgres import invoke
from .possession_facts import command as review_possession
from .possession_facts import evidence as possession_evidence, generations, lookup as lookup_possession
from .restore_assignments import assigned, change_assignment
from .scope import organization_scope, locked_operation
from .store import export_closed

router = APIRouter(prefix='/v1/data-requests', tags=['data-requests'])


class Command(Contract):
    schema_version: Literal['data-requests.v1']
    operation_id: str = Field(pattern=r'^[a-zA-Z0-9_-]{1,96}$')
    kind: Literal['export', 'delete']
    expected_revision: Literal[0]

    @field_validator('expected_revision', mode='before')
    @classmethod
    def require_numeric_revision(cls, value):
        if isinstance(value, bool):
            raise ValueError('Expected numeric revision zero.')
        return value


async def call(request, method, values, *, lock_key=None):
    async with unit_of_work(request.app.state.pool, lock_key=lock_key) as tx:
        account, _ = await live_actor(tx, request, lock=True)
        subject = str(account['id'])
        organization = await organization_scope(tx, account['id'], request.query_params.get('organization_id'))
        scope = [subject, subject, organization]
        now = datetime.now(timezone.utc)
        args = values(scope, now)
        try:
            already_created = method == 'create' and await tx.fetchval(
                'SELECT 1 FROM identity_data_requests WHERE id=$1', args[0])
            operator = None
            if method == 'create' and not already_created:
                operator = await tx.fetchval('''SELECT g.subject_id FROM identity_access_grants g
                        JOIN identity_accounts a ON a.id=g.subject_id
                        WHERE g.organization_id IS NULL AND g.revoked_at IS NULL AND a.status='active'
                        AND g.permissions && ARRAY['identity.membership.manage','identity.data-requests.oversight']
                        AND ($2='delete' OR g.subject_id<>$1)
                        ORDER BY g.subject_id LIMIT 1 FOR SHARE OF g''', account['id'], args[4])
                if operator is None:
                    raise PublicError('unavailable', 'Request oversight is unavailable.', status=503)
            if method == 'dispatch':
                await tx.fetchval('SELECT id FROM identity_data_requests WHERE id=$1 FOR UPDATE', args[0])
                body = await invoke(tx, 'lookup', [*args, now], operator=None)
                if export_closed(body, now):
                    return []
            result = await invoke(tx, method, args, operator=str(operator) if operator is not None else None)
            commands = result if method == 'dispatch' else []
            if method == 'create' and not already_created:
                commands = await invoke(tx, 'dispatch', [args[0], *scope], operator=str(operator))
            if commands:
                for command in commands:
                    event = EventEnvelope(id=uuid5(NAMESPACE_URL, 'beirut-time:data-request:' + command['command_id']),
                        type='data-requests.command.v1', source='identity', subject=command['subject_id'],
                        request_id=request.state.request_id, data=command)
                    await enqueue(tx, event, ['data-request:' + command['domain']])
            return result
        except ValueError as error:
            code = str(error)
            raise PublicError(code, 'The data request could not be completed.',
                              status=403 if code == 'denied' else 409) from None


@router.post('')
async def command(body: Command, request: Request):
    return await call(request, 'create', lambda scope, now: [body.operation_id, *scope, body.kind, 0, now],
                      lock_key='data-request:create:' + body.operation_id)


@router.get('')
async def page(request: Request, page: int = Query(0, ge=0, le=100000), page_size: int = Query(20, ge=1, le=50)):
    return await call(request, 'page', lambda scope, now: [*scope, now, page, page_size])


@router.get('/operations/{operation_id}')
@router.get('/{operation_id}')
async def lookup(operation_id: str, request: Request):
    return await call(request, 'lookup', lambda scope, now: [operation_id, *scope, now])


@router.get('/operations/{operation_id}/export')
@router.get('/{operation_id}/export')
async def export(operation_id: str, request: Request):
    async with unit_of_work(request.app.state.pool) as tx:
        account, _ = await live_actor(tx, request, lock=True)
        subject = str(account['id'])
        organization = await organization_scope(tx, account['id'], request.query_params.get('organization_id'))
        scope = [operation_id, subject, subject, organization]
        try:
            refs = await invoke(tx, 'download_refs', [*scope, datetime.now(timezone.utc)], operator=None)
            content = await tx.fetchval('SELECT content FROM identity_data_exports WHERE operation_id=$1', operation_id)
            if content is None:
                raise PublicError('unavailable', 'Private export delivery is unavailable.', status=503)
            content = bytes(content)
            verify_attachment(operation_id, content, sum(item['size'] for item in refs), organization)
            await live_actor(tx, request, lock=True)
            await invoke(tx, 'download_refs', [*scope, datetime.now(timezone.utc)], operator=None)
        except ValueError as error:
            code = str(error)
            raise PublicError(code, 'The data request could not be completed.',
                              status=403 if code == 'denied' else 409) from None
    return Response(content, media_type='application/octet-stream', headers={
        'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="personal-data.bin"'})


@router.post('/{operation_id}/dispatch')
async def dispatch(operation_id: str, request: Request):
    commands = await call(request, 'dispatch', lambda scope, now: [operation_id, *scope])
    return {'queued': len(commands)}


@router.get('/operations/{operation_id}/producer-facts')
@router.get('/{operation_id}/producer-facts')
async def producer_facts(operation_id: str, request: Request, include_bytes: bool = False,
                         after: Annotated[str | None, Query(max_length=128)] = None):
    if not include_bytes:
        body = await call(request, 'lookup', lambda scope, now: [operation_id, *scope, now])
        return {
            'schema_version': 'data-request-producer.v1',
            'operation_id': body['operation_id'],
            'subject_id': body['subject_id'],
            'organization_id': body['organization_id'],
            'request_revision': body['revision'],
            'state': body['state'],
        }

    return await restore_facts(operation_id, request, include_bytes=True, after=after)


@router.get('/{operation_id}/producer-facts/metadata')
async def producer_metadata(operation_id: str, request: Request,
                            after: Annotated[str | None, Query(max_length=128)] = None):
    return await restore_facts(operation_id, request, include_bytes=False, after=after)


@router.get('/{operation_id}/producer-facts/removals')
async def producer_removals(operation_id: str, request: Request,
                            after: Annotated[str | None, Query(max_length=128)] = None):
    from .facts import deletion_facts

    async with unit_of_work(request.app.state.pool) as tx:
        account, _ = await live_actor(tx, request)
        reader = account['id']
        subject = await operation_subject(tx, operation_id)
        await lock_accounts(tx, reader, subject)
        await live_actor(tx, request, lock=True)
        organization = await organization_scope(tx, reader, request.query_params.get('organization_id'))
        if reader != subject and not await assigned(tx, operation_id, subject, reader, organization):
            raise PublicError('denied', 'Current removal facts assignment required.', status=403)
        result = await deletion_facts(tx, operation_id, subject, organization, after)
        if reader != subject:
            await tx.execute("""INSERT INTO identity_security_audit
                (id,actor_id,resource_id,action,outcome,request_id)
                VALUES(gen_random_uuid(),$1,$2,'data-request.removals.read','accepted',$3)""",
                reader, subject, request.state.request_id)
        return result


async def restore_facts(operation_id, request, *, include_bytes, after):
    from .facts import current, enforce_deadlines

    async with unit_of_work(request.app.state.pool) as tx:
        actor, _ = await live_actor(tx, request)
        subject = await operation_subject(tx, operation_id)
        if subject == actor['id']:
            raise PublicError('denied', 'Independent restore authority required.', status=403)
        organization = await restore_scope(tx, request, operation_id, actor['id'], subject)
        result = await current(tx, operation_id, subject, organization=organization, include_bytes=include_bytes, after=after)
        await tx.execute("""INSERT INTO identity_security_audit
            (id,actor_id,resource_id,action,outcome,request_id)
            VALUES(gen_random_uuid(),$1,$2,$4,'accepted',$3)""",
            actor['id'], subject, request.state.request_id,
            'data-request.restore.read' if include_bytes else 'data-request.restore.metadata')
        if include_bytes:
            # A session can expire while the private byte page is assembled.
            await live_actor(tx, request, lock=True)
        enforce_deadlines(result, datetime.now(timezone.utc))
    # Transaction finalization can also cross a deadline.
    enforce_deadlines(result, datetime.now(timezone.utc))
    return result


async def operation_subject(tx, operation_id):
    subject_id = await tx.fetchval(
        "SELECT body::jsonb->>'subject_id' FROM identity_data_requests WHERE id=$1", operation_id)
    if subject_id is None:
        raise PublicError('denied', 'Current request scope required.', status=403)
    return UUID(subject_id)


async def restore_scope(tx, request, operation_id, reader, subject):
    await lock_accounts(tx, reader, subject)
    await live_actor(tx, request, lock=True)
    organization = await organization_scope(tx, reader, request.query_params.get('organization_id'))
    await organization_scope(tx, subject, organization)
    if not await assigned(tx, operation_id, subject, reader, organization):
        raise PublicError('denied', 'Current restore assignment required.', status=403)
    return organization


class Recovery(Contract):
    expected_revision: int = Field(ge=1)


@router.post('/{operation_id}/recover-dispatch')
async def recover_dispatch(operation_id: str, body: Recovery, request: Request):
    async with unit_of_work(request.app.state.pool) as tx:
        account, _ = await live_actor(tx, request, lock=False)
        subject = await tx.fetchval("SELECT body::jsonb->>'subject_id' FROM identity_data_requests WHERE id=$1",
                                    operation_id)
        await lock_accounts(tx, account['id'], *([subject] if subject else []))
        await live_actor(tx, request, lock=True)
        if not await current_operator(tx, account['id']):
            raise PublicError('denied', 'Current request oversight required.', status=403)
        operation = await locked_operation(tx, operation_id, source_work=True)
        if export_closed(operation, datetime.now(timezone.utc)):
            raise PublicError('conflict', 'Submit a new export request.', status=409)
        if operation['responsible_operator_id'] != str(account['id']):
            raise PublicError('denied', 'Assigned request oversight required.', status=403)
        leased = await tx.fetchval("""SELECT 1 FROM outbox
            WHERE envelope->>'type'='data-requests.command.v1'
            AND envelope->'data'->>'operation_id'=$1 AND leased_until>clock_timestamp() LIMIT 1""", operation_id)
        if leased:
            raise PublicError('conflict', 'Wait for the current delivery attempt.', status=409)
        try:
            result = await invoke(tx, 'recover_dispatch', [operation_id, operation['actor_id'],
                operation['subject_id'], operation['organization_id'], str(account['id']), body.expected_revision],
                operator=str(account['id']), operator_verified=True, source_work=operation['kind'] == 'delete')
        except ValueError:
            raise PublicError('stale', 'Refresh the current request.', status=409) from None
        await tx.execute("""UPDATE outbox SET attempts=0,available_at=now()
            WHERE envelope->>'type'='data-requests.command.v1'
            AND envelope->'data'->>'operation_id'=$1 AND attempts>=5
            AND delivered_at IS NULL AND (leased_until IS NULL OR leased_until<now())""", operation_id)
        return result


router.add_api_route('/possession-reviews/{photo_id}', review_possession, methods=['POST'])
router.add_api_route("/possession-reviews/{photo_id}/evidence", possession_evidence, methods=["GET"])
router.add_api_route("/possession-reviews/listings/{listing_id}/generations", generations, methods=["GET"])
router.add_api_route("/possession-reviews/listings/{listing_id}", lookup_possession, methods=["GET"])


class SessionSelection(Contract):
    session_ids: list[UUID] = Field(min_length=1, max_length=100)


@router.post('/{operation_id}/producer-facts/sessions')
async def producer_session_facts(operation_id: str, body: SessionSelection, request: Request):
    from .facts import session_facts

    async with unit_of_work(request.app.state.pool) as tx:
        account, _ = await live_actor(tx, request)
        actor = account['id']
        subject = await operation_subject(tx, operation_id)
        if actor == subject:
            await live_actor(tx, request, lock=True)
            organization = await organization_scope(tx, actor, request.query_params.get('organization_id'))
        else:
            organization = await restore_scope(tx, request, operation_id, actor, subject)
            if not await tx.fetchval("""SELECT 1 FROM identity_data_requests r
                JOIN identity_accounts a ON a.id=$2
                WHERE r.id=$1 AND r.body::jsonb->>'kind'='export' AND a.status='active'""",
                operation_id, subject):
                raise PublicError('denied', 'Current restore authority required.', status=403)
        return await session_facts(tx, operation_id, subject, organization, body.session_ids)


router.add_api_route('/{operation_id}/restore-assignments', change_assignment, methods=['POST'])

router.add_api_route('/{operation_id}/oversight-takeover', take_over, methods=['POST'])
