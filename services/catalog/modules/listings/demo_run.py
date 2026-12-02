"""Demo-only: the four watches of one Lab story run, made through the app's own listing routes.

A story run (Identity's `POST /v1/demo-entry/runs`) has its own made-up dealer business and one staff person who
may list for it. This route is what the Lab calls with that staff person's own sign-in, once, after Start: it makes
the run's auction watch, Buy Now watch, offer watch and rival watch the way the demo seed does, by the same create,
photo, quote, publish and auction steps (see fixtures.py), each asked of the real route with the caller's own
bearer token, so every rule of those routes still applies. It adds no table and changes no existing behaviour.

It answers 404 unless BT_ENVIRONMENT is `demo`. The caller must hold the listing grant for the run's own business
and no other: the business id must be the one derived from the run's name, and Identity must report it as a sample
business with the run's invented name, so another run's staff, or any account that is not a run's staff, is refused.
Only the demo's own photos and prices are used (the fixture file and its image manifest).

Repeating the call is safe: every step carries a fixed key made from the run and the item, so a repeat reads what
exists and finishes what an interrupted call left, and never makes a second set. One call per run works at a time;
a second one meanwhile is told to try again in a moment.
"""
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
import httpx
from fastapi import APIRouter, HTTPException, Request
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime import demo_seed
from .dependencies import principal, seller_scope, upstream
from .fixtures import lot_request, listing_facts, opens_lot, publication_quote_request, quote_operation

router = APIRouter()
RUN = re.compile(r'^run-[0-9a-f]{8}$')
# The demo's own stock (demo/listings.json) the four tour watches are made from, by the Lab's names for them.
ITEMS = {'auctionWatch': 'DEMO-WATCH-08', 'buyNowWatch': 'DEMO-WATCH-09', 'rivalWatch': 'DEMO-WATCH-10',
         'offerWatch': 'DEMO-WATCH-11'}
WAITING = ('try_later', 'The sample watches are still being made, try again in a moment.')


def not_ready(why: str):
    return PublicError('try_later', 'The sample watches could not be made yet, try again in a moment.', status=503,
                       details={'step': why})


def clients(request: Request):
    """The three services the steps call, as httpx clients (tests supply their own on app.state)."""
    given = getattr(request.app.state, 'demo_run_clients', None)
    if given is not None:
        return given, False
    urls = {'catalog': os.getenv('CATALOG_URL', 'http://catalog:8000'), 'pricing': os.getenv('PRICING_URL', 'http://pricing:8000'),
            'auction': os.getenv('BT_AUCTION_URL', os.getenv('AUCTION_URL', 'http://auction:8000'))}
    return {name: httpx.AsyncClient(base_url=url, timeout=30) for name, url in urls.items()}, True


async def ask(client, method, path, step, **options):
    try:
        response = await client.request(method, path, **options)
    except httpx.HTTPError:
        raise not_ready(step) from None
    if response.status_code >= 400:
        raise not_ready(step)
    return response.json()


async def make_watch(request, services, item, key, images, manifest, selected, bearer):
    """One watch, every step fixed by its key, so a repeat or a resumed call changes nothing it already did."""
    head = {'Authorization': bearer}
    created = await ask(services['catalog'], 'POST', '/v1/seller/listings', 'create', params=selected,
                        headers={**head, 'Idempotency-Key': key + ':create'},
                        json={'facts': listing_facts(item, key), 'demo_key': key})
    row = await ask(services['catalog'], 'GET', f"/v1/seller/listings/{created['id']}", 'read', params=selected, headers=head)
    if row['status'] != 'published':
        asset = manifest[item['image_ids'][0]]
        if not row['photo_ids']:
            uploaded = await ask(
                services['catalog'], 'POST', f"/v1/seller/listings/{row['id']}/media", 'photo', params=selected,
                content=images[asset['id']],
                headers={**head, 'Idempotency-Key': key + ':photo', 'If-Match': str(row['revision']),
                         'Content-Type': 'application/octet-stream', 'X-Media-Kind': 'public_photo',
                         'X-Public-Safe': 'true', 'X-Demo-Asset': asset['id']})
            row = uploaded['listing']
        if row['status'] == 'publication_pending':
            quote = row['fee_snapshot']
        else:
            quote = await ask(services['pricing'], 'POST', '/v1/quotes', 'quote',
                              headers={**head, 'Idempotency-Key': quote_operation(key, row['revision'])},
                              json=publication_quote_request(row))
        row = await ask(services['catalog'], 'POST', f"/v1/seller/listings/{row['id']}/publish", 'publish', params=selected,
                        headers={**head, 'Idempotency-Key': key + ':publish', 'If-Match': str(row['revision'])},
                        json={'fee_quote_id': quote['id'], 'rules_version': quote['schedule_id']})
        if row.get('status') != 'published':
            raise not_ready('publish')
    if opens_lot(item):
        lots = await ask(services['auction'], 'GET', '/v1/auctions', 'lot-read', params={'listing_id': row['id']}, headers=head)
        if not lots['items']:
            outcome = await ask(services['auction'], 'POST', '/v1/auctions', 'lot', params=selected,
                                headers={**head, 'Idempotency-Key': key + ':auction'},
                                json=lot_request(item, row['id'], datetime.now(timezone.utc)))
            if outcome.get('status') != 'succeeded':
                raise not_ready('lot')
    return row['id']


@router.post('/v1/demo-runs/{run}/watches')
async def run_watches(run: str, request: Request):
    if os.getenv('BT_ENVIRONMENT') != 'demo' or not RUN.fullmatch(run):
        raise HTTPException(404)
    person = await principal(request)
    business = demo_seed.run_business(run)
    seller_scope(person)
    if person.actor.organization_id != business.id:
        raise AccessDenied('This sign-in is not for this run')
    seller_scope(person, 'identity.listings.publish')
    official = await upstream(request, 'identity', 'GET', f'/v1/businesses/{business.id}')
    if not isinstance(official, dict) or official.get('id') != str(business.id) or official.get('sample') is not True \
            or official.get('public_name') != business.public_name:
        raise AccessDenied('This is not the business of this run')
    root = Path(os.getenv('BT_DEMO_ROOT', '/app/demo'))
    stock = {item['id']: item for item in json.loads((root / 'listings.json').read_text())['listings']}
    manifest = {asset['id']: asset for asset in json.loads((root / 'images-manifest.json').read_text())['assets']}
    images = {}
    for name in ITEMS.values():
        asset = manifest[stock[name]['image_ids'][0]]
        content = (root / 'watches' / Path(asset['file']).name).read_bytes()
        if hashlib.sha256(content).hexdigest() != asset['local_sha256']:
            raise PublicError('demo_asset_invalid', 'A sample photo does not match its record.', status=500)
        images[asset['id']] = content
    # One setup per run at a time: the lock lives on one connection for the call and is gone when it is released.
    async with request.app.state.pool.acquire() as lock:
        if not await lock.fetchval('SELECT pg_try_advisory_lock(hashtextextended($1,0))', 'catalog:demo-run:' + run):
            raise PublicError(*WAITING, status=409)
        services, own = clients(request)
        try:
            selected = {'organization_id': str(business.id)}
            ids = {}
            for field, name in ITEMS.items():
                ids[field] = await make_watch(request, services, stock[name], f'{run}-{name}', images, manifest,
                                              selected, request.headers['Authorization'])
            return ids
        finally:
            if own:
                for client in services.values():
                    await client.aclose()
            await lock.execute('SELECT pg_advisory_unlock_all()')
