"""Deploy-applied registration of the demo set's catalogue watches (bt_runtime.demo_catalogue).

Catalog publishes each catalogue listing only once Orders answers for its physical watch, so this step registers
each one first, exactly as Catalog's publication asks Orders to: the watch row (available, marked demo, at the
listing revision publication gives it), a register audit row and the watch-registered event. Every row and event
is entered in the seed's ownership record, so removal deletes exactly these and nothing else. A pinned watch id
or listing id already held by a row the seed did not insert is logged as foreign and never touched.

An auction watch is then committed to its auction exactly as Auction's own opening asks Orders to (the auction-open
commitment: fenced for the auction, not yet committed by a bid, with its audit row and commitment-changed event),
but only once Catalog's public listing shows it published at the revision it was registered for, with that
registration. A watch Catalog has not published yet waits for a later deploy (deploy Orders, then Catalog, then
Orders and Auction again). The auction's id is the seed's own (auction_id), which Auction's seed step opens.
"""
import asyncio
import os

import httpx

from bt_runtime import demo_catalogue, demo_seed
from service_app.orders_kernel import record_fact
from .repository import audit, event

# A catalogue draft is revision 1, its attached photo makes it 2 and publication 3: the revision Catalog's own
# publication registers the watch at.
LISTING_REVISION = 3
# Registration leaves the watch at revision 1; the auction-open commitment makes it 2.
REGISTERED_REVISION = 1
CATALOG_SECONDS = 2.5
CATALOG_CONCURRENCY = 8
FENCE = '''UPDATE l08_watches SET status='fenced',source_id=$2,source_kind='auction_open',auction_committed=false,
    revision=revision+1 WHERE id=$1 AND listing_id=$3 AND status='available' AND sale_mode='auction'
    AND listing_revision=$4 AND revision=$5 RETURNING *'''


async def apply(settings):
    if not demo_seed.enabled():
        return {'skipped': 'switch'}
    counts = {'created': 0, 'kept': 0, 'foreign': 0}
    catalogue = demo_seed.catalogue()
    async with demo_seed.transaction(settings.database_url, 'orders-allocation') as tx:
        for listing in catalogue:
            if await demo_seed.owned(tx, 'l08_watches', {'id': listing.watch_id}, listing.key):
                counts['kept'] += 1
                continue
            owner, organization = demo_seed.handoff_ids(listing.sample_set, listing.holder)
            sale_mode = demo_catalogue.WAYS[listing.watch['way']][1]
            created = await tx.fetchval('''INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,
                listing_revision,sale_mode,is_demo) VALUES($1,$2,$3,$4,$5,$6,true) ON CONFLICT DO NOTHING RETURNING id''',
                listing.watch_id, listing.id, owner, organization, LISTING_REVISION, sale_mode)
            if created is None:
                demo_seed.report('orders-allocation', f'foreign {listing.key}: pinned watch or listing already in use')
                counts['foreign'] += 1
                continue
            await demo_seed.record(tx, listing.key, 'l08_watches', {'id': created})
            await audit(tx, created, 'service:catalog', 'register', 'Listing publication', 1)
            entry = await tx.fetchval("SELECT id FROM l08_audit WHERE resource_id=$1 AND action='register' ORDER BY id DESC LIMIT 1",
                                      created)
            await demo_seed.record(tx, listing.key, 'l08_audit', {'id': entry})
            async with demo_seed.events(tx, listing.key):
                await event(tx, demo_seed.REQUEST, 'watch-registered', created, 1)
            counts['created'] += 1
    auctions = [listing for listing in catalogue if listing.watch['way'] == 'auction']
    if auctions:
        counts.update(await commit_auctions(settings, auctions))
    return counts


def catalog_url() -> str:
    # The same address Orders reaches Catalog at.
    return os.getenv('BT_CATALOG_URL', os.getenv('CATALOG_URL', 'http://catalog:8000'))


def auction_id(listing):
    """The seed's auction for a catalogue auction watch; Auction's seed step opens it under this same id."""
    return demo_seed.seed_id(listing.key + ':auction')


def published(listing, answer) -> bool:
    """True only when Catalog's public listing is this seed listing, published at LISTING_REVISION and marked demo,
    with the registration Orders gave it for auction."""
    if not isinstance(answer, dict):
        return False
    registration = answer.get('registration')
    return (answer.get('id') == str(listing.id) and answer.get('status') == 'published'
            and answer.get('revision') == LISTING_REVISION and answer.get('is_demo') is True
            and answer.get('physical_watch_id') == str(listing.watch_id)
            and isinstance(registration, dict) and registration.get('watch_id') == str(listing.watch_id)
            and registration.get('listing_id') == str(listing.id) and registration.get('sale_mode') == 'auction')


async def publications(listings) -> set:
    """The ids of the listings Catalog shows published as the seed published them."""
    found = set()
    gate = asyncio.Semaphore(CATALOG_CONCURRENCY)
    async with httpx.AsyncClient(base_url=catalog_url(), timeout=CATALOG_SECONDS) as client:

        async def one(listing):
            async with gate:
                try:
                    response = await client.get(f'/v1/listings/{listing.id}')
                    shown = response.status_code == 200 and published(listing, response.json())
                except (httpx.HTTPError, ValueError):
                    shown = False
            if shown:
                found.add(listing.id)

        await asyncio.gather(*(one(listing) for listing in listings))
    return found


async def commit_auctions(settings, listings) -> dict:
    """Fence each of the seed's registered auction watches for its auction once Catalog has published it."""
    counts = {'fenced': 0, 'catalog_waiting': 0}
    candidates = []
    async with demo_seed.transaction(settings.database_url, 'orders-auctions') as tx:
        for listing in listings:
            if await demo_seed.owned(tx, 'l08_watches', {'id': listing.watch_id}, listing.key) and await tx.fetchval(
                    "SELECT status='available' AND revision=$2 FROM l08_watches WHERE id=$1",
                    listing.watch_id, REGISTERED_REVISION):
                candidates.append(listing)
    if not candidates:
        return counts
    # Asked outside any transaction, so no lock is held while Catalog answers.
    shown = await publications(candidates)
    async with demo_seed.transaction(settings.database_url, 'orders-auctions') as tx:
        for listing in candidates:
            if listing.id not in shown:
                demo_seed.report('orders-auctions', f'waiting {listing.key}: Catalog has not published it')
                counts['catalog_waiting'] += 1
                continue
            if not await demo_seed.owned(tx, 'l08_watches', {'id': listing.watch_id}, listing.key):
                continue
            row = await tx.fetchrow(FENCE, listing.watch_id, auction_id(listing), listing.id, LISTING_REVISION,
                                    REGISTERED_REVISION)
            if row is None:
                continue
            await audit(tx, listing.watch_id, 'service:auction', 'auction_open', 'Open ordinary auction', row['revision'])
            entry = await tx.fetchval("SELECT id FROM l08_audit WHERE resource_id=$1 AND action='auction_open' "
                                      'ORDER BY id DESC LIMIT 1', listing.watch_id)
            await demo_seed.record(tx, listing.key, 'l08_audit', {'id': entry})
            async with demo_seed.events(tx, listing.key):
                await record_fact(tx, demo_seed.REQUEST_ID, 'commitment-changed', listing.watch_id, row['revision'],
                                  {'listing_id': str(listing.id), 'status': 'fenced', 'kind': 'auction_open'})
            counts['fenced'] += 1
    return counts
