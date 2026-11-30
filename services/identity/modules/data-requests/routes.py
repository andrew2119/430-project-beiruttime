"""Private routes for the signed-in member's own data requests."""
from fastapi import APIRouter, Request

from bt_contracts.identity.data_requests.current import DeletionCommand, DeletionState, ExportCommand
from bt_contracts_core.errors import PublicError

router = APIRouter(prefix='/v1/data-requests', tags=['data-requests'])


def provider(request: Request):
    current = getattr(request.app.state, 'data_requests_provider', None)
    if current is None:
        raise PublicError('unavailable', 'Service is temporarily unavailable.', status=503)
    return current


@router.get('', response_model=DeletionState)
async def status(request: Request):
    return await provider(request).status(request)


@router.post('/deletion', response_model=DeletionState)
async def deletion(request: Request, command: DeletionCommand):
    return await provider(request).deletion(request, command)


@router.post('/export')
async def export(request: Request, command: ExportCommand):
    return await provider(request).export(request, command)
