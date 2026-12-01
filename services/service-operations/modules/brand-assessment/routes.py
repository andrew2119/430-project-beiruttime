"""Composition supplies the authenticated identity and the current-provider store."""
import asyncpg
from uuid import UUID
from fastapi import APIRouter, Depends, Request
from bt_contracts.service.brand_assessment.v1 import Command
from bt_contracts_core.errors import PublicError
from .service import Rejected, current_view, record_body, recorded
from .dependencies import assessment_store, peer_service, request_facts, scoped_identity

UNAVAILABLE = (asyncpg.exceptions.LockNotAvailableError, asyncpg.exceptions.QueryCanceledError, TimeoutError)
# The service's own closed outcome codes travel in the platform error envelope, so a client can tell stale from claimed.
MESSAGES = {'unavailable': 'The assessment cannot be checked right now.', 'denied': 'This assessment is not available to you.',
            'awaiting_people': 'This request has no linked watch or chosen people yet, so it cannot be assessed.'}
CONFLICT = 'The assessment changed or cannot take this step now.'


def rejected(code):
    status = 503 if code == 'unavailable' else 403 if code == 'denied' else 409
    return PublicError(code, MESSAGES.get(code, CONFLICT), status=status)


def router_for(store_dependency, command_type, current_identity):
    router = APIRouter(prefix='/v1/brand-assessments')

    async def invoke(call):
        try:
            return await call()
        except Rejected as error:
            raise rejected(str(error)) from None
        except UNAVAILABLE:
            # A held lock or a slow statement is a bounded outage, never a partial write.
            raise rejected('unavailable') from None

    async def command(subject_id: str, body: command_type, identity=Depends(current_identity), store=Depends(store_dependency)):
        if (body.subject_id != subject_id or body.actor_id != identity.actor_id
                or body.organization_id != identity.organization_id):
            raise rejected('denied')
        return await invoke(lambda: store.command(body))

    @router.get('/{subject_id}')
    async def read(subject_id: str, identity=Depends(current_identity), store=Depends(store_dependency)):
        return await invoke(lambda: store.read(identity.actor_id, identity.organization_id, subject_id))

    @router.get('/{subject_id}/operations/{operation_id}')
    async def operation(subject_id: str, operation_id: str, identity=Depends(current_identity), store=Depends(store_dependency)):
        result = await invoke(lambda: store.lookup(identity.actor_id, identity.organization_id, subject_id, operation_id))
        if result is None:
            raise PublicError('not_found', 'No such operation for this assessment.', status=404)
        return result

    router.add_api_route('/{subject_id}/commands', command, methods=['POST'])
    return router


router = router_for(assessment_store, Command, scoped_identity)

internal = APIRouter(prefix='/internal/v1/brand-assessments', dependencies=[Depends(peer_service)])


@internal.get('/{assessment_id}/current')
async def current(assessment_id: UUID, request: Request):
    """Catalog's approval and Pricing's brand quote bind this read; it grants no approval or execution itself."""
    pool = request.app.state.pool
    requested_id = str(assessment_id)
    try:
        record = await recorded(pool, requested_id)
        if record is None:
            raise PublicError('not_found', 'No such current assessment.', status=404)
        subject = record['subject_id']
        facts = await request_facts(request, subject)
        async with pool.acquire(timeout=2) as conn:
            record = await record_body(conn, subject)
        if record is None or record.get('assessment_id') != requested_id:
            raise PublicError('not_found', 'No such current assessment.', status=404)
        if facts is None:
            raise rejected('unavailable')
        return current_view(record, *facts)
    except UNAVAILABLE:
        raise rejected('unavailable') from None
    except (KeyError, TypeError, ValueError, AttributeError):
        raise rejected('unavailable') from None
