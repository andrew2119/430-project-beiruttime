"""Tells a customer which care request their pages work on, so nobody types a reference."""
from fastapi import APIRouter, Request

from .case import current_case
from .identity import business_name, customer

router = APIRouter(prefix='/v1/care-cases', tags=['care requests'])


@router.get('/current')
async def current(request: Request):
    person = await customer(request)
    async with request.app.state.pool.acquire(timeout=2) as connection:
        case = await current_case(connection, person.actor.subject_id)
    if case is None or not case.published:
        return {'case': None}
    return {'case': {'request_id': case.request_id, 'watch_id': case.watch_id, 'organization_id': case.organization_id,
                     'customer_id': case.customer_id, 'capabilities': sorted(case.capabilities),
                     'business_name': await business_name(request, case.organization_id)}}
