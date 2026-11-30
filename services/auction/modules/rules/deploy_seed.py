"""Deploy-applied opening of the demo set's catalogue auctions (bt_runtime.demo_catalogue).

Each catalogue auction watch is opened exactly as the app's own opening opens one (`engine.create`): the lot row
under the seed's auction id, at the watch's demo price with no reserve, the catalogue's bid steps and its end slot,
for the published listing revision, and the auction-opened event. It is opened only once Orders publicly answers
for the watch as committed to an auction (fenced for auction, marked demo, at the revision its auction-open
commitment gives it), which Orders' seed step does only for the seed's own auction id after Catalog shows the
listing published; a watch Orders has not committed yet waits for a later deploy. An auction whose end has passed
is never opened. The lot and the event are entered in the seed's ownership record; the operation receipt and
publication watermark the app keeps for its own requests are not written, so removal can delete what the seed
wrote. A lot that bids or a close already refer to is kept by removal. A pinned auction, listing or watch id held
by a row the seed did not insert is logged as foreign and never touched.
"""
import asyncio
import json
import os

import httpx
from pydantic import ValidationError

from bt_contracts.auction.core.models import MAX_MINOR, AuctionRules
from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue
from bt_runtime import demo_catalogue, demo_seed
from service_app.engine import public_lot

# Registration gives the listing revision 3 and the watch revision 1; the auction-open commitment makes it 2.
LISTING_REVISION = 3
COMMITTED_REVISION = 2
ORDERS_SECONDS = 2.5
ORDERS_CONCURRENCY = 8
OPEN = '''INSERT INTO auction_lots(id,listing_id,watch_id,seller_id,seller_organization_id,currency,opening_minor,
    reserve_minor,increment_bands,starts_at,ends_at,commitment_id,high_value_minor,listing_revision,scheduled_ends_at)
    VALUES($1,$2,$3,$4,$5,'USD',$6,NULL,$7::jsonb,$8,$9,$10,$11,$12,$9) ON CONFLICT DO NOTHING RETURNING *'''


def orders_url() -> str:
    # The same address Auction's own requests reach Orders at.
    return os.getenv('ORDERS_API_URL', os.getenv('ORDERS_URL', 'http://orders:8000'))


def auction_id(listing):
    """The seed's auction for a catalogue auction watch, the same id Orders' seed step commits the watch to."""
    return demo_seed.seed_id(listing.key + ':auction')


def committed(listing, answer) -> bool:
    """True only when Orders' public answer is this watch and listing, marked demo, fenced for auction at the
    revision the auction-open commitment gives it."""
    return (isinstance(answer, dict) and answer.get('watch_id') == str(listing.watch_id)
            and answer.get('listing_id') == str(listing.id) and answer.get('sale_mode') == 'auction'
            and answer.get('status') == 'fenced' and answer.get('is_demo') is True
            and answer.get('revision') == COMMITTED_REVISION)


async def commitments(listings) -> set:
    """The ids of the listings whose watch Orders shows committed to an auction."""
    found = set()
    gate = asyncio.Semaphore(ORDERS_CONCURRENCY)
    async with httpx.AsyncClient(base_url=orders_url(), timeout=ORDERS_SECONDS) as client:

        async def one(listing):
            async with gate:
                try:
                    response = await client.get(f'/v1/listings/{listing.id}/availability')
                    shown = response.status_code == 200 and committed(listing, response.json())
                except (httpx.HTTPError, ValueError):
                    shown = False
            if shown:
                found.add(listing.id)

        await asyncio.gather(*(one(listing) for listing in listings))
    return found


def rules(listing, starts_at, ends_at) -> AuctionRules:
    """The auction's rules, validated as the app validates an opening request."""
    return AuctionRules(
        currency='USD',
        opening_minor=listing.watch['price_usd'] * 100,
        increment_bands=[{'from_minor': start, 'step_minor': step} for start, step in demo_catalogue.AUCTION_BANDS],
        reserve_minor=None,
        starts_at=starts_at,
        ends_at=ends_at,
    )


def high_value() -> int:
    # The same threshold the app's opening stores with a USD lot.
    value = int(os.environ.get('AUCTION_HIGH_VALUE_USD_MINOR', '1000000'))
    if not 1 <= value <= MAX_MINOR:
        raise ValueError('The auction rules are unavailable')
    return value


async def apply(settings):
    if not demo_seed.enabled():
        return {'skipped': 'switch'}
    counts = {'opened': 0, 'kept': 0, 'foreign': 0, 'orders_waiting': 0}
    ends = demo_catalogue.auction_ends()
    candidates = []
    async with demo_seed.transaction(settings.database_url, 'auction-open') as tx:
        for listing in demo_seed.catalogue():
            if listing.watch['way'] != 'auction':
                continue
            if await demo_seed.owned(tx, 'auction_lots', {'id': auction_id(listing)}, listing.key):
                counts['kept'] += 1
            else:
                candidates.append(listing)
    if not candidates:
        return counts
    # Asked outside any transaction, so no lock is held while Orders answers.
    shown = await commitments(candidates)
    threshold = high_value()
    async with demo_seed.transaction(settings.database_url, 'auction-open') as tx:
        for listing in candidates:
            if listing.id not in shown:
                demo_seed.report('auction-open', f'waiting {listing.key}: Orders has not committed its watch')
                counts['orders_waiting'] += 1
                continue
            now = await tx.fetchval('SELECT clock_timestamp()')
            try:
                lot_rules = rules(listing, now, ends[listing.item])
            except ValidationError:
                demo_seed.report('auction-open', f'invalid {listing.key}: its auction rules do not validate')
                counts['invalid'] = counts.get('invalid', 0) + 1
                continue
            if lot_rules.ends_at <= now:
                continue
            owner, organization = demo_seed.handoff_ids(listing.sample_set, listing.holder)
            auction = auction_id(listing)
            lot = await tx.fetchrow(
                OPEN, auction, listing.id, listing.watch_id, owner, organization, lot_rules.opening_minor,
                json.dumps([band.model_dump() for band in lot_rules.increment_bands]), lot_rules.starts_at,
                lot_rules.ends_at, str(auction), threshold, LISTING_REVISION)
            if lot is None:
                demo_seed.report('auction-open', f'foreign {listing.key}: pinned auction, listing or watch already in use')
                counts['foreign'] += 1
                continue
            await demo_seed.record(tx, listing.key, 'auction_lots', {'id': auction})
            async with demo_seed.events(tx, listing.key):
                await enqueue(tx, EventEnvelope(type='auction.opened.v1', source='auction', subject=str(auction),
                                                time=now, request_id=demo_seed.REQUEST_ID, data=public_lot(lot, now)),
                              ['catalog'])
            counts['opened'] += 1
    return counts
