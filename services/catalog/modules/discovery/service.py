"""Compose current public reads without inventing stock, assurance or auction time."""
import asyncio
import contextvars
import logging
import time
from collections import deque
from contextlib import aclosing
from dataclasses import dataclass
from bt_contracts_core.errors import PublicError
from . import search as repository
from .dependencies import Reads
from .models import Assurance, HistoryPage, Photo, SearchPage, Seller, SellerListing, SellerListings, WatchDetail, WatchSummary
from .upstream import money


def unavailable():return PublicError('unavailable','Current marketplace information is unavailable.',status=503)


logger=logging.getLogger('beirut_time')
# The stage a page search is in, so a 503 names where it ended. Holds no listing or personal data.
_stage=contextvars.ContextVar('discovery_stage',default=None)


def stage(name, **detail):
    trail=_stage.get()
    if trail is not None:trail.update(stage=name,**detail)


def log_unavailable(reads, started, reason):
    trail=_stage.get() or {}
    logger.warning('catalog.discovery.unavailable',extra={'fields':{**trail,'reason':reason,
        'elapsed_ms':round((time.monotonic()-started)*1000),'request_id':getattr(reads,'request_id',None)}})


def business_eligible(business):
    return business is not None and business.state == 'active' and business.platform_onboarded and business.authenticated_business and 'sales' in business.capabilities


@dataclass
class Resolved:
    source: object
    availability: object
    business: object
    timing: object
    timing_known: bool

    @property
    def authority_known(self):
        return self.availability is not None and(self.source.seller_type=='private'or self.business is not None)and self.timing_known

    @property
    def state(self):
        if not self.authority_known:return 'unavailable'
        if self.source.seller_type != 'private' and not business_eligible(self.business):return 'unavailable'
        if self.availability.status=='reserved':return 'reserved'
        if self.source.facts.sale_mode=='auction':
            if self.timing is None:return 'not_started'
            if self.availability.status!='fenced':return 'unavailable'
            return 'ended'if self.timing.status=='ended'else 'available'
        return 'available'if self.availability.status=='available'else 'unavailable'


async def resolve_one(source, reads: Reads, timings, missing, business_cache):
    business_task=None
    if source.organization_id is not None:
        key=(source.organization_id,source.seller_type)
        if key not in business_cache:business_cache[key]=asyncio.create_task(reads.business(source))
        business_task=business_cache[key]
    availability_task=asyncio.create_task(reads.availability(source))
    if business_task:availability,business=await asyncio.gather(availability_task,business_task)
    else:availability,business=await availability_task,None
    needs_timing=source.facts.sale_mode=='auction'
    known=not needs_timing or(timings is not None and(source.id in timings or source.id in missing))
    return Resolved(source,availability,business,timings.get(source.id)if timings else None,known)


async def resolve(sources, reads: Reads, timings, missing, business_cache):
    return await asyncio.gather(*(resolve_one(source,reads,timings,missing,business_cache)for source in sources))


# A page's peer reads start together, at most this many at once, instead of in serial batches:
# serial batches made a cold first page pay every batch's wait in turn and pass its budget.
RESOLVE_WIDTH=8


async def resolved_in_order(sources, reads, timings, missing, business_cache):
    """Yield each source resolved, in source order; reads still running when the caller stops are cancelled."""
    waiting=iter(sources);running=deque()
    def start():
        source=next(waiting,None)
        if source is not None:running.append(asyncio.ensure_future(resolve_one(source,reads,timings,missing,business_cache)))
    for _ in range(RESOLVE_WIDTH):start()
    try:
        while running:
            result=await running[0]
            running.popleft();start()
            yield result
    finally:
        for task in running:task.cancel()
        if running:await asyncio.gather(*running,return_exceptions=True)


def title(source):return f'{source.facts.brand} {source.facts.model}'.strip()


def photo(source, asset, variant, credit=None):
    caption=None
    if credit:
        caption=' · '.join(part for part in (credit.credit,credit.source_url,credit.license,credit.license_url,credit.changes)if part)
        # Credits stored before the plain-dash rule may still join a title and its author with a long dash.
        caption=caption.replace('\u2014','-').replace('\u2013','-')
    return Photo(id=str(asset),url=f'/api/web/v1/catalog/v1/listings/{source.id}/photos/{asset}/{variant}',alt=(credit.alt_en if credit and credit.alt_en else title(source)),alt_ar=(credit.alt_ar if credit and credit.alt_ar else title(source)),credit=caption)


def summary(result):
    source=result.source
    return WatchSummary(id=str(source.id),revision=source.revision,title=title(source),brand=source.facts.brand,model=source.facts.model,location=source.facts.location,
        price=money(source.facts.price_minor,source.facts.currency)if source.facts.price_minor is not None else None,
        sale_mode={'fixed_price':'fixed','auction':'auction','offer':'offer'}[source.facts.sale_mode],sale_state=result.state,
        thumbnail=photo(source,source.cover_id,'thumb'),published_at=source.published_at,
        ends_at=result.timing.current_ends_at if result.timing else None,demo=source.is_demo)


async def _read_candidates(pool, filters, cursor):
    async with pool.acquire(timeout=.2)as conn:return await repository.candidates(conn,filters,cursor)


async def find(pool, reads, filters, cursor=''):
    started=time.monotonic();_stage.set({'stage':'start'})
    try:
        async with asyncio.timeout(.95):
            page = await _ending_search(pool,reads,filters,cursor)if filters.sort=='ending_soon'else await _catalog_search(pool,reads,filters,cursor)
            try:
                async with asyncio.timeout(.15):page.total = await reads.search_total(filters,page.server_time)
            except (TimeoutError,OSError):pass
            return page
    except(TimeoutError,OSError,*repository.UNAVAILABLE_SOURCE)as error:
        log_unavailable(reads,started,type(error).__name__)
        raise unavailable()from None
    except PublicError as error:
        if error.status==503:log_unavailable(reads,started,error.code)
        raise


async def _catalog_search(pool, reads, filters, cursor):
    stage('candidates')
    candidates,more,window,now=await _read_candidates(pool,filters,cursor)
    ids=[source.id for source,_ in candidates if source.facts.sale_mode=='auction']
    stage('timing_batch',candidates=len(candidates))
    timings,missing=await reads.timing_batch(ids)
    stage('resolve',timing_known=timings is not None,resolved=0)
    cache={};found=[];last_scanned=None
    async with aclosing(resolved_in_order([source for source,_ in candidates],reads,timings,missing,cache))as results:
        index=-1
        async for result in results:
            index+=1;stage('resolve',timing_known=timings is not None,resolved=index)
            if not result.authority_known:
                stage('authority_unknown',availability=result.availability is not None,business=result.business is not None,timing=result.timing_known)
                raise unavailable()
            last_scanned=(result.source,candidates[index][1])
            if result.state=='available':found.append((summary(result),candidates[index][1]))
            if len(found)>filters.limit:break
    stage('total')
    has_more=len(found)>filters.limit or more
    items=[item for item,_ in found[:filters.limit]]
    if not items and more:raise PublicError('search_window_unavailable','Refine the search and try again.',status=503)
    if len(found)>filters.limit:
        last,key=found[filters.limit-1];identifier=last.id
    elif last_scanned:
        source,key=last_scanned;identifier=str(source.id)
    else:key,identifier='0',None
    next_cursor=repository.encode_cursor(filters,key,identifier,window)if has_more and identifier else None
    return SearchPage(items=items,next_cursor=next_cursor,server_time=now)


async def _ending_search(pool, reads, filters, cursor):
    stage('ending_search')
    async with pool.acquire(timeout=.2)as conn:now=await conn.fetchval('SELECT clock_timestamp()')
    _,provider_cursor,window=repository.decode_cursor(cursor,filters,now)if cursor else(None,None,now)
    found=[];seen=set();cache={};last_scanned=None;more=False
    for _ in range(3):
        page=await reads.endings(provider_cursor,100)
        if page is None:raise unavailable()
        ids=[item.listing_id for item in page.items]
        if len(set(ids))!=len(ids):raise unavailable()
        async with pool.acquire(timeout=.2)as conn:rows=await repository.by_ids(conn,filters,ids,window)
        matching=[(item,rows[item.listing_id])for item in page.items if item.auction_id not in seen and item.listing_id in rows and rows[item.listing_id].facts.sale_mode=='auction']
        for start in range(0,len(matching),4):
            batch=matching[start:start+4]
            timing_map={item.listing_id:item for item,_ in batch}
            resolved=await resolve([source for _,source in batch],reads,timing_map,set(),cache)
            for result,(timing,_)in zip(resolved,batch):
                if not result.authority_known:raise unavailable()
                seen.add(timing.auction_id);last_scanned=timing.auction_id
                if result.state=='available':found.append((summary(result),timing.auction_id))
                if len(found)>filters.limit:break
            if len(found)>filters.limit:break
        more=page.next_cursor is not None
        if len(found)>filters.limit:break
        if not more:break
        provider_cursor=page.next_cursor
    items=[item for item,_ in found[:filters.limit]]
    if not items and more:raise PublicError('search_window_unavailable','Refine the search and try again.',status=503)
    identifier=found[filters.limit-1][1]if len(found)>filters.limit else(provider_cursor if more else last_scanned)
    next_cursor=repository.encode_cursor(filters,'0',identifier,window)if(len(found)>filters.limit or more)and identifier else None
    return SearchPage(items=items,next_cursor=next_cursor,server_time=now)


SELLER_LISTING_BUDGET=100


async def seller_listings(pool, reads, kind, seller_id, page):
    """Exact count of what a shopper can act on now; any unknown authority fails the whole page."""
    try:
        async with asyncio.timeout(.95):
            async with pool.acquire(timeout=.2)as conn:sources,now=await repository.seller_sources(conn,kind,seller_id,SELLER_LISTING_BUDGET)
            if len(sources)>SELLER_LISTING_BUDGET:raise unavailable()
            timings,missing=await reads.timing_batch([source.id for source in sources if source.facts.sale_mode=='auction'])
            cache={};available=[]
            for start in range(0,len(sources),8):
                for result in await resolve(sources[start:start+8],reads,timings,missing,cache):
                    if not result.authority_known:raise unavailable()
                    if result.state=='available':available.append(result.source)
    except(TimeoutError,OSError,*repository.UNAVAILABLE_SOURCE):raise unavailable()from None
    rows=available[(page-1)*20:page*20]
    return SellerListings(seller_kind=kind,seller_id=str(seller_id),page=page,total=len(available),items=[SellerListing(id=str(source.id),title=title(source))for source in rows],server_time=now)

async def raw_detail(pool, identifier):
    try:
        async with pool.acquire(timeout=.2)as conn:return await repository.detail(conn,identifier)
    except(TimeoutError,OSError,*repository.UNAVAILABLE_SOURCE):raise unavailable()from None


async def canonical(pool, reads, identifier):
    source=await raw_detail(pool,identifier)
    if source.organization_id is not None:
        try:
            async with asyncio.timeout(.5):business=await reads.business(source)
        except TimeoutError:raise unavailable()from None
        if business is None:raise unavailable()
        if not business_eligible(business):
            raise PublicError('listing_ineligible','This business cannot currently offer this listing.',status=403)
    return source


async def view(pool, reads, identifier):
    source=await raw_detail(pool,identifier)
    try:
        async with asyncio.timeout(.85):
            (timings,missing),credits=await asyncio.gather(reads.timing_batch([source.id])if source.facts.sale_mode=='auction'else _no_timing(),reads.credits(source))
            result=(await resolve([source],reads,timings,missing,{}))[0]
            public_facts = await reads.public_facts(source) if source.organization_id is None or business_eligible(result.business) else None
    except(TimeoutError,OSError):
        result=Resolved(source,None,None,None,False);credits=None;public_facts=None
    base=summary(result).model_dump()
    if credits is None:base['thumbnail']=None
    facts=source.facts
    parts=[f'{item.component} · {item.provenance} · {item.modifier} · {item.warranty_issuer}'+(f' · {item.notes}'if item.notes else '')for item in facts.modifications]
    official=source.seller_type!='private'
    verified=official and result.business is not None and result.business.state=='active'and result.business.platform_onboarded and result.business.authenticated_business
    return WatchDetail(**base,history_next_cursor=public_facts.history_next_cursor if public_facts else None,history_revision=public_facts.revision if public_facts else None,no_documents=facts.no_documents,history=public_facts.history if public_facts else None,reference=facts.reference or None,year=facts.year,component_wear=facts.component_wear,description='',condition=facts.condition,
        included_items=facts.included,modified=facts.modified,modified_parts=parts,
        photos=[photo(source,asset,'detail',credits[asset])for asset in source.photo_ids]if credits is not None else [],media_state='available'if credits is not None else'unavailable',
        seller=Seller(id=str(source.seller_id),profile_id=None if source.seller_type=='brand' else str(source.organization_id or source.seller_id),city=public_facts.city if public_facts else None,display_name=result.business.public_name if result.business else source.seller_label,kind=source.seller_type,completed_sales=public_facts.released_sales if public_facts else None,joined_at=public_facts.joined_at if public_facts else None,review_distribution=public_facts.review_distribution if public_facts else None),
        assurance=Assurance(kind='official_business'if official else'private_inspection',status=('onboarded'if verified else'unavailable')if official else private_inspection(public_facts)))


def private_inspection(public_facts):
    """A private watch's inspection state. Once the facts read answers with no result, it is pending
    (packages/contracts-catalog/discovery/README.md: "Private watches explicitly show independent
    inspection pending; no pass is fabricated."); with no facts read, it stays unavailable."""
    if public_facts is None:return 'unavailable'
    return public_facts.inspection or 'pending'


async def _no_timing():return {},set()


async def history(pool, reads, identifier, cursor, listing_revision, revision):
    source = await canonical(pool, reads, identifier)
    if source.revision != listing_revision:
        raise PublicError('stale_revision', 'The listing changed. Reload the watch history.', status=409)
    try:
        async with asyncio.timeout(.5):
            facts = await reads.public_facts(source, cursor, revision)
    except (TimeoutError, OSError):
        raise unavailable() from None
    if facts is None:raise unavailable()
    return HistoryPage(history=facts.history, next_cursor=facts.history_next_cursor,
        revision=facts.revision, listing_revision=source.revision)
