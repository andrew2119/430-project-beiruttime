"""Authorized work for the selected business: Orders answers every current fact, this module keeps the work record.

A job's customer reads the recorded steps of their own job."""
import asyncio
from datetime import datetime, timezone
from uuid import UUID
import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.routing import APIRoute
from bt_contracts.service.authorized_work.v1 import Command, QualityCheck
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import require_scope
from .store import Rejected
from .dependencies import current_customer, current_scope, work_store

WRITE = 'business.jobs.write'
UNAVAILABLE = (asyncpg.exceptions.LockNotAvailableError, asyncpg.exceptions.QueryCanceledError, TimeoutError)
MESSAGES = {
    'unavailable': 'Orders could not confirm this job right now. Keep this operation and retry it.',
    'denied': 'This job is not available to you.',
    'expired': 'This job authorization has lapsed. Reload the job and try again.',
    'unpaid': "Work on this job waits until the customer's payment is held.",
    'custody_not_current': 'The watch is not currently received for this job.',
    'commitment_not_current': 'The watch is no longer committed to this job.',
    'paused': 'Work on this job is paused until Orders resolves the incident.',
    'stale': 'This job changed. Reload it and try again.',
    'duplicate_conflict': 'This operation reference was already used for a different entry.',
    'invalid_page': 'This page is not available.',
    'invalid_cursor': 'This page link is no longer valid. Start from the first page.',
    'work_not_complete': 'The quality check waits until every agreed line is recorded as done.',
    'own_work': 'A different staff member must check this job, because you recorded work on it.',
    'already_passed': 'This job already passed its quality check.',
}
CORRECTION = 'Correct the entry and submit it again. Nothing was recorded.'


def status_for(code):
    if code == 'unavailable':
        return 503
    if code == 'denied':
        return 403
    if code in ('invalid_page', 'invalid_cursor', 'invalid_time'):
        return 422
    return 409


def rejected(error):
    code = str(error)
    return PublicError(code, MESSAGES.get(code, CORRECTION), status=status_for(code),
                       details={'not_applied': error.not_applied})


class BoundedRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        async def bounded(request: Request):
            if request.method == 'POST':
                chunks = bytearray()
                try:
                    async with asyncio.timeout(2):
                        async for chunk in request.stream():
                            if len(chunks) + len(chunk) > 131072:
                                raise HTTPException(413)
                            chunks.extend(chunk)
                except TimeoutError:
                    raise HTTPException(408) from None
                request._body = bytes(chunks)
            return await handler(request)
        return bounded


def create_router(store_dependency, scope_dependency, clock=lambda: datetime.now(timezone.utc),
                  customer_dependency=current_customer):
    router = APIRouter(prefix='/v1/authorized-work', route_class=BoundedRoute, tags=['authorized work'])

    async def invoke(call):
        try:
            return await call()
        except Rejected as error:
            raise rejected(error) from None
        except UNAVAILABLE:
            # A held lock or a slow statement is a bounded outage, never a partial write.
            raise rejected(Rejected('unavailable')) from None

    def writes(scope):
        try:
            require_scope(scope.principal, WRITE, scope.organization_id)
        except AccessDenied:
            return False
        return True

    async def post(body: Command, scope=Depends(scope_dependency), store=Depends(store_dependency)):
        # Checked here before anything is retained, so a member who may only read never leaves a pending entry.
        if not writes(scope):
            raise rejected(Rejected('denied'))
        return await invoke(lambda: store.execute(body, scope.actor_id, scope.organization_id, clock()))

    async def get(operation_id: UUID, scope=Depends(scope_dependency), store=Depends(store_dependency)):
        return await invoke(lambda: store.lookup(operation_id, scope.actor_id, scope.organization_id, clock()))

    async def context(subject_id: UUID, scope=Depends(scope_dependency), store=Depends(store_dependency)):
        return await invoke(lambda: store.context(subject_id, scope.actor_id, scope.organization_id, clock()))

    async def history(subject_id: UUID, offset: int = Query(0, ge=0), scope=Depends(scope_dependency),
                      store=Depends(store_dependency)):
        return await invoke(lambda: store.history(subject_id, scope.actor_id, scope.organization_id, clock(), offset))

    async def jobs(limit: int = Query(20, ge=1, le=50), cursor: str | None = Query(None, max_length=200),
                   scope=Depends(scope_dependency), store=Depends(store_dependency)):
        return await invoke(lambda: store.jobs(scope.organization_id, limit, cursor, scope.actor_id, clock()))

    async def mine(subject_id: UUID, customer=Depends(customer_dependency), store=Depends(store_dependency)):
        async def steps():
            await customer.confirm(subject_id)
            return await store.steps(subject_id)
        return await invoke(steps)

    async def quality(subject_id: UUID, scope=Depends(scope_dependency), store=Depends(store_dependency)):
        return await invoke(lambda: store.quality(subject_id, scope.actor_id, scope.organization_id, clock(),
                                                  writes(scope)))

    async def check(subject_id: UUID, body: QualityCheck, scope=Depends(scope_dependency),
                    store=Depends(store_dependency)):
        if not writes(scope):
            raise rejected(Rejected('denied'))
        return await invoke(lambda: store.check(subject_id, body, scope.actor_id, scope.organization_id, clock()))

    router.add_api_route('/jobs', jobs, methods=['GET'])
    router.add_api_route('/mine/{subject_id}', mine, methods=['GET'])
    router.add_api_route('/subjects/{subject_id}/observations', history, methods=['GET'])
    router.add_api_route('/subjects/{subject_id}/quality', quality, methods=['GET'])
    router.add_api_route('/subjects/{subject_id}/quality', check, methods=['POST'])
    router.add_api_route('/subjects/{subject_id}', context, methods=['GET'])
    router.add_api_route('/commands', post, methods=['POST'])
    router.add_api_route('/operations/{operation_id}', get, methods=['GET'])
    return router


router = create_router(work_store, current_scope)
