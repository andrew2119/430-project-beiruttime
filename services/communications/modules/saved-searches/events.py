"""Authenticated targeted delivery with atomic per-recipient receipts."""
import asyncio
from uuid import UUID
from asyncpg import UniqueViolationError
import jwt
from fastapi import APIRouter, HTTPException, Request
from bt_runtime.app.db import unit_of_work
from bt_contracts_core.models import EventEnvelope
from bt_contracts.comms.saved_searches.models import Publication, PublicationHandoff
from . import service
from .http import BoundedRoute

router = APIRouter(route_class=BoundedRoute)


@router.post('/internal/v1/saved-searches/events')
async def events(event: EventEnvelope, request: Request):
    authorize(event, request, 'catalog.listing-published.v1')
    return await targeted(event, request)


def authorize(event, request, event_type):
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise HTTPException(503)
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    try:
        claims = jwt.decode(token, settings.service_auth_public_key, algorithms=['RS256'],
                            issuer=settings.auth_issuer, audience=settings.service_name,
                            options={'require': ['exp', 'iat', 'iss', 'aud', 'sub', 'type']})
        if claims['type'] != 'service' or claims['sub'] != 'catalog':
            raise HTTPException(403)
    except jwt.InvalidTokenError:
        raise HTTPException(401) from None
    if event.source != 'catalog' or event.type != event_type:
        raise HTTPException(403)


async def targeted(event, request):
    try:
        data = dict(event.data)
        owner = UUID(data.pop('recipient_id'))
        publication = Publication.model_validate(data)
    except (ValueError, TypeError, KeyError):
        service.fail('invalid_publication', 422)
    if event.subject != str(publication.listing_id) or event.time != publication.published_at:
        service.fail('invalid_publication', 422)
    # The occurrence is a source publication, while envelope IDs may differ per recipient.
    try:
        async with asyncio.timeout(service.DELIVERY_TIMEOUT):
            provider = await verify(request, 'verify_publication', publication)
            async with unit_of_work(request.app.state.pool) as tx:
                await tx.execute("SET LOCAL idle_in_transaction_session_timeout='8000'")
                await retain_publication(tx, publication, queued=False)
                await tx.execute(
                    'SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'saved-searches:' + str(owner),
                )
                await service.deliver(tx, owner, publication, provider)
    except TimeoutError:
        service.fail('unavailable', 503)
    return {'accepted': True}


async def verify(request, method, publication):
    provider = getattr(request.app.state, 'saved_search_catalog', None)
    verified = await service.call(provider, method, publication)
    if type(verified) is not bool:
        service.fail('unavailable', 503)
    if not verified:
        service.fail('invalid_publication', 422)
    return provider


@router.post('/internal/v1/saved-searches/publications')
async def publication_received(event: EventEnvelope, request: Request):
    authorize(event, request, 'catalog.saved-search-publication.v1')
    try:
        publication = PublicationHandoff.model_validate(event.data)
    except ValueError:
        service.fail('invalid_publication', 422)
    if event.subject != str(publication.listing_id) or event.time != publication.published_at:
        service.fail('invalid_publication', 422)
    await verify(request, 'verify_handoff', publication)
    async with unit_of_work(request.app.state.pool) as tx:
        if publication.published_at > await tx.fetchval('SELECT clock_timestamp()'):
            service.fail('invalid_publication', 422)
        await retain_publication(tx, publication, queued=True)
    return {'accepted': True}


async def retain_publication(tx, publication, *, queued):
    # The conflict key already compares publication time as a timestamp.
    try:
        stored = await tx.fetchval(
            """INSERT INTO l22_search_publications(occurrence_id, listing_id, published_at, publication, completed, targeted_only)
            VALUES($1,$2,$3,$4::jsonb,NOT $5,NOT $5)
            ON CONFLICT(listing_id,published_at) DO UPDATE
            SET completed=l22_search_publications.completed
                AND (NOT $5 OR NOT l22_search_publications.targeted_only),
                targeted_only=l22_search_publications.targeted_only AND NOT $5
            WHERE l22_search_publications.occurrence_id=excluded.occurrence_id
                AND (l22_search_publications.publication-'published_at')=(excluded.publication-'published_at')
            RETURNING occurrence_id""",
            publication.occurrence_id, publication.listing_id, publication.published_at,
            publication.model_dump_json(), queued,
        )
    except UniqueViolationError:
        service.fail('occurrence_conflict')
    if stored is None:
        service.fail('occurrence_conflict')
