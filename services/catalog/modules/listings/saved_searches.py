"""Canonical filter and listing checks for personal saved-search delivery."""

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import Field, StrictBool, StrictInt
from uuid import UUID

from bt_contracts.comms.saved_searches.models import Criteria, Match, Publication, PublicationHandoff, Validation
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from .communications_auth import communications

SEMANTICS = 'catalog-discovery.v1'


router = APIRouter(prefix='/internal/v1/saved-searches', dependencies=[Depends(communications)])


class MatchCriteria(Contract):
    criteria: Criteria
    semantics_revision: str = Field(min_length=1, max_length=100)


class MatchRequest(MatchCriteria):
    publication: Publication
    require_handoff: StrictBool = False


class MatchBatch(Contract):
    publication: Publication
    require_handoff: StrictBool = False
    searches: list[MatchCriteria] = Field(min_length=1, max_length=10)


class VisibilityRequest(Contract):
    listing_id: UUID
    revision: StrictInt = Field(ge=1)


def discovery(request):
    for module in request.app.state.modules:
        if module.id == 'L04.discovery':
            return module
    raise HTTPException(503)


def discovery_reads(request, module):
    return module.load('dependencies.py:from_app')(request.app, request.state.request_id)


async def current(request, listing_id):
    module = discovery(request)
    reads = discovery_reads(request, module)
    try:
        return await module.load('service.py:canonical')(request.app.state.pool, reads, listing_id)
    except PublicError as error:
        if error.status in (403, 404):
            return None
        raise


@router.post('/validate')
def validate(criteria: Criteria):
    return Validation(criteria=criteria, semantics_revision=SEMANTICS)


async def publication_state(request, publication):
    return await request.app.state.pool.fetchrow(
        """SELECT status, updated_at, revision,
            EXISTS (SELECT 1 FROM catalog_listing_edits
                    WHERE listing_id=$1 AND status IN ('pending', 'committed')) AS edit_pending
        FROM catalog_listings
        WHERE id=$1 AND physical_watch_id=$2 AND published_at=$3 AND is_demo=$4 AND revision >= $5""",
        publication.listing_id, publication.watch_id, publication.published_at,
        publication.sample, publication.revision,
    )


def publication_pending():
    return PublicError('publication_pending', 'Current publication status is unresolved.', status=503)


@router.post('/verify-publication')
async def verify_publication(publication: Publication, request: Request):
    return await request.app.state.pool.fetchval(
        """SELECT EXISTS (
            SELECT 1 FROM outbox AS publication
            JOIN catalog_listings AS listing ON listing.id=$2
            WHERE publication.event_id=$1 AND publication.destination='communications-seller-workspace'
            AND publication.envelope->>'type'='catalog.listing.published.v1'
            AND publication.envelope->>'source'='catalog'
            AND publication.envelope->>'subject'=listing.id::text
            AND publication.envelope->'data'->>'listing_id'=listing.id::text
            AND publication.envelope->'data'->'revision'=to_jsonb($3::bigint)
            AND publication.envelope->'data'->'is_demo'=to_jsonb($4::boolean)
            AND listing.physical_watch_id=$5 AND listing.published_at=$6 AND listing.is_demo=$4
        )""", publication.occurrence_id, publication.listing_id, publication.revision,
        publication.sample, publication.watch_id, publication.published_at,
    )


async def retained_handoff(publication, request):
    return await request.app.state.pool.fetchval(
        """SELECT EXISTS (
            SELECT 1 FROM outbox
            WHERE destination='communications-saved-searches'
            AND envelope->>'type'='catalog.saved-search-publication.v1'
            AND envelope->>'source'='catalog'
            AND envelope->>'subject'=($2::jsonb)->>'listing_id'
            AND (envelope->>'time')::timestamptz=$3
            AND envelope->'data'->>'occurrence_id'=$1
            AND (envelope->'data'->>'published_at')::timestamptz=$3
            AND (envelope->'data')-'published_at'=($2::jsonb)-'published_at'
        )""", str(publication.occurrence_id), publication.model_dump_json(), publication.published_at,
    )


@router.post('/verify-handoff')
async def verify_handoff(publication: PublicationHandoff, request: Request):
    return await retained_handoff(publication, request)


@router.post('/match')
async def match(body: MatchRequest, request: Request):
    result, = await match_searches(request, body.publication, [body], body.require_handoff)
    return result


@router.post('/match-batch')
async def match_batch(body: MatchBatch, request: Request):
    return await match_searches(request, body.publication, body.searches, body.require_handoff)


async def match_searches(request, publication, searches, require_handoff):
    if any(search.semantics_revision != SEMANTICS for search in searches):
        raise HTTPException(409)
    if require_handoff and not await retained_handoff(publication, request):
        raise publication_pending()
    state = await publication_state(request, publication)
    if state is not None and (state['status'] == 'withdrawal_pending' or state['edit_pending']):
        raise publication_pending()
    source = await current(request, publication.listing_id)
    public = (
        source is not None and source.physical_watch_id == publication.watch_id
        and source.revision >= publication.revision and source.published_at == publication.published_at
        and source.is_demo == publication.sample
    )
    matches = [False] * len(searches)
    if public:
        module = discovery(request)
        async with request.app.state.pool.acquire() as tx:
            matches = [
                await matches_publication(tx, module, source, publication, search.criteria)
                for search in searches
            ]
        if any(matches) and not await currently_searchable(request, module, source, 'newest'):
            matches = [False] * len(searches)
    # A withdrawal or edit can change availability during the authority reads.
    if await publication_state(request, publication) != state:
        raise publication_pending()
    binding = publication.model_dump(include={'occurrence_id', 'listing_id', 'watch_id', 'revision'})
    return [
        Match(**binding, semantics_revision=SEMANTICS, matches=matched, currently_public=public)
        for matched in matches
    ]


async def matches_publication(tx, module, source, publication, criteria):
    filters = module.load('search.py:Filters')(**criteria.model_dump())
    if filters.sort == 'ending_soon' and source.facts.sale_mode != 'auction':
        return False
    clauses, args, bind = await module.load('search.py:conditions')(tx, filters, publication.published_at)
    if filters.sort == 'ending_soon':
        clauses.append("facts->>'sale_mode'='auction'")
    identifier, revision = bind(source.id), bind(publication.revision)
    physical_watch, published = bind(publication.watch_id), bind(publication.published_at)
    sample = bind(publication.sample)
    return await tx.fetchval(
        f"""SELECT EXISTS(SELECT 1 FROM (
            SELECT listing.seller_id, listing.published_at,
                CASE WHEN listing.revision = {revision} THEN listing.facts ELSE edit.before_facts END AS facts
            FROM catalog_public_listings_v1 AS listing
            LEFT JOIN catalog_listing_history AS edit
                ON edit.listing_id=listing.id AND edit.revision={revision}::bigint+1
            WHERE listing.id={identifier} AND listing.revision >= {revision}
                AND listing.physical_watch_id={physical_watch} AND listing.published_at={published}
                AND listing.is_demo={sample}
        ) AS publication_facts WHERE facts IS NOT NULL AND {' AND '.join(clauses)})""",
        *args,
    )


async def currently_searchable(request, module, source, sort):
    auction = source.facts.sale_mode == 'auction'
    if sort == 'ending_soon' and not auction:
        return False
    reads = discovery_reads(request, module)
    timings, missing = await reads.timing_batch([source.id]) if auction else ({}, set())
    resolved, = await module.load('service.py:resolve')([source], reads, timings, missing, {})
    # Publication precedes auction creation. Keep the original occurrence pending until timing exists.
    if not resolved.authority_known or (auction and resolved.timing is None):
        raise module.load('service.py:unavailable')()
    return resolved.state == 'available'


@router.post('/visible')
async def visible(body: VisibilityRequest, request: Request):
    source = await current(request, body.listing_id)
    return source is not None and source.revision >= body.revision
