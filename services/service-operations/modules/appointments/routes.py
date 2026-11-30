"""A customer asks for a Beirut time; only the business confirms it."""
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Query, Request
from pydantic import ValidationError

from bt_contracts.service.appointments.v1 import Binding, Command, Context, Visit
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import require_scope
from . import store
from .dependencies import official, principal
from .model import Rejected

router = APIRouter(prefix='/v1/appointments', tags=['appointments'])
MESSAGES = {
    'already_requested': 'You already asked for this time. It is in your visits.',
    'appointment_exists': 'This visit has already been requested.',
    'cancelled': 'This visit was cancelled.',
    'choice_changed': 'The saved service choice no longer names this business.',
    'confirmation_conflict': 'This visit is not waiting for confirmation.',
    'denied': 'You cannot change this visit.',
    'duplicate_conflict': 'This request was already used for a different change.',
    'elapsed': 'Choose a time that has not passed.',
    'instant_mismatch': 'The chosen time does not match the date and time.',
    'missing_time': 'The clocks move forward over this time in Beirut. Choose another time.',
    'not_found': 'No visit was found.',
    'repeated_time': 'This time happens twice in Beirut. Choose which one you mean.',
    'slot_conflict': 'Another confirmed visit overlaps this time.',
    'stale_revision': 'This visit changed. Review the latest details.',
    'too_many_visits': 'Cancel one of your open visits before asking for another.',
}


def clock(request):
    supplied = getattr(request.app.state, 'appointments_clock', None)
    return supplied() if supplied else datetime.now(timezone.utc)


def refusal(error: Rejected):
    return PublicError(error.code, MESSAGES[error.code], status=error.status,
                       details={'candidates': list(error.candidates)} if error.candidates else None)


async def customer(request):
    actor = await principal(request)
    if 'buyer' not in actor.roles:
        raise PublicError('buyer_required', 'A buyer account is required.', status=403)
    return actor.actor.subject_id


async def staff(request, organization_id, *permissions):
    scoped = await principal(request, organization_id)
    for permission in permissions[:-1]:
        try:
            require_scope(scoped, permission, organization_id)
            return scoped
        except AccessDenied:
            continue
    require_scope(scoped, permissions[-1], organization_id)
    return scoped


@router.get('/context')
async def context(request: Request):
    """The business and bindings a new request would use, from the saved service choice."""
    person = await customer(request)
    async with request.app.state.pool.acquire(timeout=2) as conn:
        choice = await conn.fetchrow('SELECT * FROM directory_choices WHERE actor_id=$1', person)
    if not choice:
        return Context(binding=None, business_name=None)
    business = await official(request, choice['organization_id'])
    return Context(binding=Binding(**store.binding(choice, person)), business_name=business.public_name)


@router.post('/commands')
async def commands(request: Request):
    raw = await request.body()
    if len(raw) > 4096:
        raise PublicError('request_too_large', 'The request is too large.', status=413)
    try:
        command = Command.model_validate_json(raw)
    except ValidationError:
        raise PublicError('invalid_request', 'Check the visit details.', status=422) from None
    actor = await principal(request)
    person = actor.actor.subject_id
    if command.actor_id != person:
        raise refusal(Rejected('denied', 403))
    for_business = command.kind == 'confirm'
    if command.kind == 'cancel':
        async with request.app.state.pool.acquire(timeout=2) as conn:
            own = await conn.fetchval('SELECT 1 FROM appointment_visits WHERE id=$1 AND customer_id=$2',
                                      command.appointment_id, person)
        for_business = not own
    if for_business:
        try:
            await staff(request, command.organization_id, 'business.jobs.write')
        except AccessDenied:
            if command.kind != 'cancel':
                raise
            # Someone else's visit and a visit that does not exist look the same.
            raise refusal(Rejected('not_found', 404)) from None
    elif 'buyer' not in actor.roles:
        raise PublicError('buyer_required', 'A buyer account is required.', status=403)
    earlier = await store.replayed(request.app.state.pool, command)
    if earlier:
        return earlier
    business = None
    if command.kind != 'cancel':
        try:
            business = await official(request, command.organization_id)
        except PublicError:
            # The same change may have been saved while the business was being checked.
            earlier = await store.replayed(request.app.state.pool, command)
            if earlier:
                return earlier
            raise
    try:
        return await store.execute(request.app.state.pool, command, for_business=for_business,
                                   business=business, now=clock(request))
    except Rejected as error:
        raise refusal(error) from None


@router.get('/operations/{operation_id}')
async def operation(operation_id: UUID, request: Request):
    """Finds the outcome of a change whose answer was lost; an unknown change is never a success."""
    actor = await principal(request)
    person = actor.actor.subject_id
    async with request.app.state.pool.acquire(timeout=2) as conn:
        row = await conn.fetchrow("""SELECT r.result,v.customer_id,v.organization_id FROM appointment_receipts r
            JOIN appointment_visits v ON v.id=r.appointment_id
            WHERE r.operation_id=$1 AND r.actor_id=$2""", operation_id, person)
    if not row:
        raise refusal(Rejected('not_found', 404))
    if row['customer_id'] != person:
        await staff(request, row['organization_id'], 'business.jobs.write')
    return Visit.model_validate_json(row['result'])


@router.get('')
async def visits(request: Request):
    return {'items': await store.mine(request.app.state.pool, await customer(request), clock(request))}


@router.get('/business')
async def business_visits(request: Request, organization_id: UUID = Query()):
    await staff(request, organization_id, 'business.records.read', 'business.jobs.write')
    return {'items': await store.for_organization(request.app.state.pool, organization_id, clock(request))}
