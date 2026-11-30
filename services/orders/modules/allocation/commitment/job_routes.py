"""Authenticated typed job allocation and exact recovery routes."""

from typing import Annotated

from fastapi import APIRouter, Depends, Header, Path, Request
from bt_contracts.orders.allocation.guarded_v3 import ALLOCATION_TRANSPORT, JobBinding
from bt_contracts_core.errors import AccessDenied
from service_app.orders_dependencies import principal
from service_app.marketplace_admission import require_admission
from service_app.request_body import command_body
from .jobs import allocate_job, lookup_job, recover_job
from .routes import require_key

router = APIRouter()


def job_actor(actor, binding):
    if actor.actor.subject_id != binding.actor_id or actor.actor.organization_id != binding.organization_id:
        raise AccessDenied('Current job organization and actor are required')


async def read_binding(request: Request) -> JobBinding:
    return await command_body(request, JobBinding)


@router.post(ALLOCATION_TRANSPORT['command'])
@router.post('/v3/job-allocations')
async def allocate_typed_job(request: Request, actor=Depends(principal), body: JobBinding = Depends(read_binding),
                             idempotency_key: str = Header(default='')):
    job_actor(actor, body)
    require_key(body, idempotency_key)

    async def new_activity(tx):
        await require_admission(tx, request, actor)

    return await allocate_job(request.app.state.pool, body, request_id=request.state.request_id,
                              authority=getattr(request.app.state, 'job_allocation_authority', None),
                              admit_new=new_activity)


@router.post('/v3/job-allocations/lookup')
async def lookup_typed_job(request: Request, actor=Depends(principal), body: JobBinding = Depends(read_binding)):
    job_actor(actor, body)
    return await lookup_job(request.app.state.pool, body,
                            authority=getattr(request.app.state, 'job_allocation_authority', None))


@router.get(ALLOCATION_TRANSPORT['lookup'].replace('{operation}', '{operation_key}'))
async def original_job_allocation(
    operation_key: Annotated[str, Path(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_.:-]+$")],
    request: Request,
    actor=Depends(principal),
):
    return await recover_job(
        request.app.state.pool, operation_key, actor.actor.subject_id, actor.actor.organization_id,
        authority=getattr(request.app.state, 'job_allocation_authority', None),
    )
