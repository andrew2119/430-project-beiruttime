from typing import Annotated, Literal
from uuid import UUID
from fastapi import APIRouter, Path, Query, Request
from bt_contracts_core.errors import PublicError
from .models import AuctionRead, HistoryPage, MAX_MINOR, SearchPage, SellerListings, WatchDetail
from .search import Filters, normalize
from .source_contract import PublicListing
from .dependencies import from_app
from . import service
from .upstream import read_auction
from .validator import validated_list

router=APIRouter(prefix='/v1/discovery/watches',tags=['public-discovery'])
canonical_router=APIRouter(tags=['public-catalog'])
Identifier=Annotated[str,Path(pattern=r'^[A-Za-z0-9_-]{1,100}$')]


def minor(value):
    if value is None:return None
    value=normalize(value)
    if not value.isascii()or not value.isdecimal()or len(value)>16 or int(value)>MAX_MINOR:
        raise PublicError('invalid_range','Enter integer minor units.',status=422)
    return int(value)


@router.get('',response_model=SearchPage)
async def find_watches(request:Request,seller_id:str=Query('',max_length=36),q:str=Query('',max_length=160),brand:str=Query('',max_length=100),model:str=Query('',max_length=160),location:str=Query('',max_length=160),
    min_minor:str|None=Query(None,max_length=16),max_minor:str|None=Query(None,max_length=16),currency:Literal['USD']='USD',sale_mode:Literal['','fixed','auction','offer']='',
    sort:Literal['newest','price_asc','price_desc','ending_soon']='newest',cursor:str=Query('',max_length=1024),limit:int=Query(12,ge=1,le=24)):
    filters=Filters(seller_id=seller_id,q=q,brand=brand,model=model,location=location,min_minor=minor(min_minor),max_minor=minor(max_minor),currency=currency,sale_mode=sale_mode,sort=sort,limit=limit)
    return validated_list(request,await service.find(request.app.state.pool,from_app(request.app,request.state.request_id),filters,cursor))


@router.get('/{identifier}',response_model=WatchDetail)
async def view_watch(identifier:Identifier,request:Request):
    return await service.view(request.app.state.pool,from_app(request.app,request.state.request_id),identifier)


@router.get('/{identifier}/auction',response_model=AuctionRead)
async def watch_auction(identifier:Identifier,request:Request):
    # Recheck public Catalog visibility, not an expensive/private detail composition.
    source=await service.raw_detail(request.app.state.pool,identifier)
    if source.facts.sale_mode!='auction':return AuctionRead(state='not_started')
    return await read_auction(getattr(request.app.state,'discovery_auction',None),str(source.id),request.state.request_id)


@canonical_router.get('/v1/listings/{identifier}',response_model=PublicListing)
async def canonical_listing(identifier:Identifier,request:Request):
    # This is publication/fact proof, NEVER current Orders availability or an
    # independent watch-authentication pass. Commands recheck their own authority.
    return await service.canonical(request.app.state.pool,from_app(request.app,request.state.request_id),identifier)


@canonical_router.get('/v1/discovery/sellers/{kind}/{seller_id}/listings',response_model=SellerListings)
async def seller_listings(request:Request,kind:Literal['private','dealer'],seller_id:str=Path(pattern=r'^[0-9a-fA-F-]{36}$'),page:int=Query(1,ge=1,le=100000)):
    # Private: the person's own private listings; dealer: the business's listings. Public facts only.
    try:seller_id=str(UUID(seller_id))
    except ValueError:raise PublicError('not_found','Seller is not publicly available.',status=404)from None
    return validated_list(request,await service.seller_listings(request.app.state.pool,from_app(request.app,request.state.request_id),kind,seller_id,page))

@router.get('/{identifier}/history', response_model=HistoryPage)
async def watch_history(identifier: Identifier, request: Request,
    listing_revision: int = Query(..., ge=1), revision: int = Query(..., ge=1),
    cursor: str = Query('', max_length=1024)):
    return await service.history(request.app.state.pool, from_app(request.app, request.state.request_id),
        identifier, cursor, listing_revision, revision)
