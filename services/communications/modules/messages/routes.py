"""Versioned adapters. Missing composition remains unavailable, never synthetic success."""
import asyncio
import inspect
import json
import os
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from bt_bulkheads import DependencyClient, Unavailable
from bt_runtime.principal import current_principal
from .domain import Denied, bounded, integer

router = APIRouter(prefix='/v1/messages', tags=['messages'])
PHOTO_UPLOAD = 5 * 1024 * 1024


def clients(app):
    if not hasattr(app.state, 'l22_clients'):
        # Lifespan-owned pools sized so one source answer fits the two-second source deadline.
        app.state.l22_clients = {
            name: DependencyClient(name, os.environ.get(name.upper() + '_API_URL', default), timeout=.8, concurrency=8)
            for name, default in [('catalog', 'http://catalog:8000'), ('orders', 'http://orders:8000')]
        }
    return app.state.l22_clients


async def close_clients(app, stop):
    clients(app)
    try:
        await stop.wait()
    finally:
        for client in app.state.l22_clients.values():
            await client.aclose()


async def settled(value):
    """The single-file test store answers directly; the live store is awaited."""
    return await value if inspect.isawaitable(value) else value


async def principal(request: Request):
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise Denied('sign_in', 401)
    try:
        result = await asyncio.wait_for(current_principal(request.app.state.identity, token, request.state.request_id), 2)
    except (TimeoutError, ValueError, TypeError):
        raise Denied('source_unavailable', 503) from None
    if isinstance(result, Unavailable):
        raise Denied('source_unavailable', 503)
    return result.actor


async def actor(request: Request):
    try:
        return await principal(request)
    except Denied as error:
        from fastapi import HTTPException
        raise HTTPException(error.status, detail={'code': error.code}) from None


def composition(request):
    state = request.app.state
    store = getattr(state, 'messages_store', None)
    provider = getattr(state, 'messages_authority', None)
    if store is None and provider is None and getattr(state, 'pool', None) is not None:
        # The service database and its source readers, scoped to this sign-in and request only.
        from .live import LiveStore, SourceAccess
        if not hasattr(state, 'l22_store'):
            state.l22_store = LiveStore(state.pool)
        upstream = clients(request.app)
        token = request.headers.get('Authorization', '').partition(' ')[2]
        return state.l22_store, SourceAccess(state.l22_store, upstream['catalog'], upstream['orders'], token, request.state.request_id)
    if store is None or provider is None:
        raise Denied('source_unavailable', 503)
    return store, provider


def labelled(thread, facts):
    return {**thread, 'context': facts.get('context') if isinstance(facts.get('context'), dict) else None}


async def source(provider, method, *args):
    try:
        return await asyncio.wait_for(getattr(provider, method)(*args), 2)
    except Denied:
        raise
    except (TimeoutError, ConnectionError, ValueError, TypeError, AttributeError):
        raise Denied('source_unavailable', 503) from None


def failure(error):
    return JSONResponse({'schema_version': 'communications.messages.v1', 'state': 'unavailable' if error.status == 503 else 'stale' if error.status == 409 else 'denied', 'code': error.code, 'error': {'code': error.code}}, status_code=error.status, headers={'Cache-Control': 'no-store'})


def scope(owner):
    return str(owner.subject_id), str(owner.organization_id) if owner.organization_id else None


@router.get('/threads')
async def threads(request: Request, cursor: int = 0, limit: int = 20, owner=Depends(actor)):
    try:
        integer(cursor)
        integer(limit, 1, 50)
        store, provider = composition(request)
        person, organization = scope(owner)
        page = await source(provider, 'listing', person, organization, cursor, limit)
        if len(page['items']) > limit:
            raise Denied('source_unavailable', 503)
        # Listing authority supplies current scoped snapshots, not private bodies.
        items = []
        for snapshot in page['items']:
            facts = snapshot['authority']
            if facts.get('actor_id') != person or facts.get('organization_id') != organization or facts.get('state') != 'authorized' or not facts.get('current_member'):
                raise Denied('scope')
            thread = await settled(store.provision(snapshot))
            await settled(store.status(thread['id'], person, organization, facts, datetime.now(timezone.utc)))
            items.append(labelled(thread, facts))
        return {'items': items, 'total': integer(page['total']), 'next_cursor': page['next_cursor']}
    except Denied as error:
        return failure(error)


@router.post('/threads')
async def open_thread(request: Request, owner=Depends(actor)):
    try:
        # Body contains only an owning record, never participants or permission flags.
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > 2048:
                raise Denied('invalid_request', 422)
        body = json.loads(raw)
        if not isinstance(body, dict) or set(body) != {'subject_id', 'kind'} or body['kind'] not in ('listing', 'order', 'business'):
            raise Denied('invalid_request', 422)
        bounded(body['subject_id'])
        store, provider = composition(request)
        person, organization = scope(owner)
        snapshot = await source(provider, 'open', person, organization, body['kind'], body['subject_id'])
        thread = await settled(store.provision(snapshot))
        await settled(store.status(thread['id'], person, organization, snapshot['authority'], datetime.now(timezone.utc)))
        return labelled(thread, snapshot['authority'])
    except (ValueError, KeyError, TypeError):
        return failure(Denied('invalid_request', 422))
    except Denied as error:
        return failure(error)


@router.get('/threads/{thread_id}')
async def read(thread_id: str, request: Request, cursor: int = 0, limit: int = 20, owner=Depends(actor)):
    try:
        store, provider = composition(request)
        person, organization = scope(owner)
        facts = await source(provider, 'current', person, organization, bounded(thread_id))
        page = await settled(store.read(thread_id, person, organization, facts, datetime.now(timezone.utc), cursor, limit))
        return {**page, 'thread': labelled(page['thread'], facts)}
    except Denied as error:
        return failure(error)


@router.get('/threads/{thread_id}/operations/{operation_id}')
async def lookup(thread_id: str, operation_id: str, request: Request, owner=Depends(actor)):
    try:
        store, provider = composition(request)
        person, organization = scope(owner)
        facts = await source(provider, 'current', person, organization, bounded(thread_id))
        return await settled(store.lookup(thread_id, person, organization, facts, datetime.now(timezone.utc), operation_id))
    except Denied as error:
        return failure(error)


@router.post('/threads/{thread_id}/commands')
async def command(thread_id: str, request: Request, owner=Depends(actor)):
    try:
        # Bound the actual stream as well as declared length, before decoding.
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > 24576:
                raise Denied('invalid_request', 422)
        body = json.loads(raw)
        store, provider = composition(request)
        person, organization = scope(owner)
        facts = await source(provider, 'current', person, organization, bounded(thread_id))
        return await settled(store.command(thread_id, person, organization, facts, datetime.now(timezone.utc), body))
    except (ValueError, TypeError):
        return failure(Denied('invalid_request', 422))
    except Denied as error:
        return failure(error)


@router.get('/threads/{thread_id}/delivery')
async def delivery(thread_id: str, request: Request, owner=Depends(actor)):
    try:
        store, provider = composition(request)
        person, organization = scope(owner)
        facts = await source(provider, 'current', person, organization, bounded(thread_id))
        return await settled(store.delivery(thread_id, person, organization, facts, datetime.now(timezone.utc)))
    except Denied as error:
        return failure(error)


@router.get('/threads/{thread_id}/status')
async def status(thread_id: str, request: Request, owner=Depends(actor)):
    try:
        store, provider = composition(request)
        person, organization = scope(owner)
        facts = await source(provider, 'current', person, organization, bounded(thread_id))
        result = await settled(store.status(thread_id, person, organization, facts, datetime.now(timezone.utc)))
        return {**result, 'thread': labelled(result['thread'], facts)}
    except Denied as error:
        return failure(error)


DECODING = asyncio.Semaphore(2)


def photos(store):
    if not hasattr(store, 'photo'):
        # Only the service database store holds protected photos.
        raise Denied('source_unavailable', 503)
    return store


@router.post('/threads/{thread_id}/photos')
async def send_photo(thread_id: str, request: Request, owner=Depends(actor)):
    """A raw image body; the command fields travel as query parameters so the bytes stay unparsed."""
    try:
        operation = bounded(request.headers.get('Idempotency-Key'))
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > PHOTO_UPLOAD:
                raise Denied('unsafe_photo', 413)
        query = request.query_params

        def number(key):
            value = query.get(key)
            if value is None:
                return None
            if not (value.isascii() and value.isdigit() and len(value) <= 15):
                raise Denied('invalid_request', 422)
            return int(value)
        # No words travel in the address: a photo goes alone and text goes as its own message.
        if set(query) - {'expected_revision', 'source_revision', 'quote_revision', 'policy_revision'}:
            raise Denied('invalid_request', 422)
        body = {'operation_id': operation, 'kind': 'send', 'expected_revision': number('expected_revision'),
                'source_revision': number('source_revision'), 'policy_revision': number('policy_revision'),
                'quote_revision': number('quote_revision'), 'body': ''}
        store, provider = composition(request)
        store = photos(store)
        from .live import scrub
        person, organization = scope(owner)
        facts = await source(provider, 'current', person, organization, bounded(thread_id))
        # Only a member's picture is decoded, a few at a time and off the request loop.
        await settled(store.status(thread_id, person, organization, facts, datetime.now(timezone.utc)))
        async with DECODING:
            clean = await asyncio.to_thread(scrub, bytes(raw))
        return await settled(store.command(thread_id, person, organization, facts, datetime.now(timezone.utc), body, clean))
    except Denied as error:
        return failure(error)


@router.get('/threads/{thread_id}/photos/{photo_id}')
async def photo(thread_id: str, photo_id: str, request: Request, owner=Depends(actor)):
    try:
        store, provider = composition(request)
        store = photos(store)
        person, organization = scope(owner)
        facts = await source(provider, 'current', person, organization, bounded(thread_id))
        content = await settled(store.photo(thread_id, person, organization, facts, datetime.now(timezone.utc), photo_id))
        # Members only, never cached by a browser or shared proxy.
        return Response(content, media_type='image/jpeg', headers={'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
                                                                     'Content-Disposition': 'inline'})
    except Denied as error:
        return failure(error)
