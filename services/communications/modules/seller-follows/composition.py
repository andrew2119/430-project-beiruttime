"""The running service: signed-in buyers' followed sellers and the pass that raises new-publication notices."""
import logging
from uuid import UUID

from bt_contracts.comms.seller_follows.schema import Command, NoticeCommand
from fastapi import APIRouter, Depends, Query, Request
from service_app.listing_facts import public_facts
from service_app.security import actor

from .records import SellerFollows, fail

router = APIRouter(prefix='/v1/seller-follows', tags=['seller-follows'])


async def buyer(request: Request, owner=Depends(actor)):
    if 'buyer' not in request.state.principal.roles:
        fail('denied')
    return owner


def records(app):
    return SellerFollows(app.state.pool, public_facts(app))


@router.get('')
async def listing(request: Request, owner=Depends(buyer), page: int = Query(0, ge=0, le=20000)):
    return await records(request.app).page(owner, page)


@router.put('')
async def change(command: Command, request: Request, owner=Depends(buyer)):
    return await records(request.app).command(owner, command)


@router.get('/sellers/{seller_id}')
async def status(seller_id: UUID, request: Request, owner=Depends(buyer)):
    return await records(request.app).status(owner, seller_id)


@router.get('/operations/{operation_id}')
async def operation(operation_id: UUID, request: Request, owner=Depends(buyer)):
    return await records(request.app).operation(owner, operation_id)


@router.get('/notices')
async def notices(request: Request, owner=Depends(buyer), page: int = Query(0, ge=0, le=20000)):
    return await records(request.app).notices(owner, page)


@router.put('/notices')
async def notice_change(command: NoticeCommand, request: Request, owner=Depends(buyer)):
    return await records(request.app).notice_command(owner, command)


@router.get('/notices/{notice_id}/destination')
async def destination(notice_id: UUID, request: Request, owner=Depends(buyer)):
    return await records(request.app).destination(owner, notice_id)


def publication_pass(app):
    """The new-publication pass, run by the saved lists worker."""
    return 20, records(app).check_due, logging.getLogger('communications.seller-follows')
