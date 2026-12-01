"""The public seller facts one watch page shows, composed by Identity from each fact's owner.

The read packages/contracts-catalog/discovery/CURRENT_V2.md assigns to Identity:
`GET /v1/public/sellers/{seller_id}/facts?watch_id=...&listing_revision=...`.
Identity states who the seller is and since when; Orders the released completed sales; Trust the
review counts and the watch's public inspection result. No owner publishes watch history entries
yet, so the record is an empty list. Every part is all or nothing: one missing, late or malformed
part means no facts at all, never a partial or invented answer.
"""
import asyncio
import os
from datetime import timezone
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse
from bt_bulkheads import DependencyClient, Unavailable

from .facts import BUSINESS, PRIVATE

# Orders lists at most this many completed sales; a full list may have been cut short, so its
# length is no exact count.
SALES_LIMIT = 100
INSPECTIONS = ('passed', 'failed', 'inconclusive')
# Catalog gives this read .35s; the parts are asked together and must all answer inside it.
BUDGET = .3
NO_STORE = {'Cache-Control': 'no-store'}


class Missing(Exception):
    """A part could not be stated, so the whole answer is unavailable."""


def clients(app):
    if not hasattr(app.state, 'seller_facts_clients'):
        app.state.seller_facts_clients = {name: DependencyClient(
            'identity.seller-facts.' + name, os.getenv(f'BT_{name.upper()}_URL', f'http://{name}:8000'),
            timeout=.25, concurrency=8, failure_threshold=3, cooldown=5)
            for name in ('orders', 'trust')}
    return app.state.seller_facts_clients


async def run(app, stop):
    try:
        await stop.wait()
    finally:
        if hasattr(app.state, 'seller_facts_clients'):
            await asyncio.gather(*(client.aclose() for client in app.state.seller_facts_clients.values()))


async def read(client, path, params=None):
    response = await client.request('GET', path, params=params)
    if isinstance(response, Unavailable) or response.status_code != 200:
        raise Missing
    try:
        body = response.json()
    except ValueError:
        raise Missing from None
    if not isinstance(body, dict):
        raise Missing
    return body


def count(value):
    if type(value) is not int or value < 0:
        raise Missing
    return value


class Providers:
    """The owners of the parts Identity does not hold."""

    def __init__(self, app):
        self.orders, self.trust = clients(app)['orders'], clients(app)['trust']

    async def released_sales(self, subject):
        items = (await read(self.orders, f'/v1/sellers/{subject}/completed-sales')).get('items')
        if not isinstance(items, list) or len(items) >= SALES_LIMIT:
            raise Missing
        return len(items)

    async def review_distribution(self, subject):
        body = await read(self.trust, f'/v1/transaction-reviews/sellers/{subject}', {'page': 1})
        values = body.get('distribution')
        if not isinstance(values, list) or len(values) != 5:
            raise Missing
        return [count(value) for value in values]

    async def inspection(self, watch):
        body = await read(self.trust, f'/v1/public/private-inspections/watches/{watch}')
        if body.get('schema_version') != 'private-inspection.v1' or body.get('watch_id') != str(watch):
            raise Missing
        result = body.get('inspection')
        if result is not None and result not in INSPECTIONS:
            raise Missing
        return result


async def seller(pool, account):
    """Who publishes under this account now: (organization, joined, revision), or None when nobody public."""
    async with pool.acquire() as connection:
        businesses = await connection.fetch(BUSINESS, account)
        if len(businesses) > 1:
            raise Missing
        if businesses:
            row = businesses[0]
            return row['id'], row['created_at'], row['revision']
        person = await connection.fetchrow(PRIVATE, account)
    return None if person is None else (None, person['created_at'], person['revision'])


def refuse(code, status):
    return JSONResponse({'code': code}, status_code=status, headers=NO_STORE)


router = APIRouter(prefix='/v1/public/sellers')


@router.get('/{seller_id}/facts')
async def facts(request: Request, seller_id: UUID, watch_id: UUID,
                listing_revision: int = Query(ge=1), cursor: str = Query('', max_length=1024),
                revision: int | None = Query(None, ge=1)):
    # The history is empty, so it has no continuation: any cursor names a page that does not exist.
    if cursor:
        return refuse('invalid_cursor', 409)
    owners = Providers(request.app)
    try:
        async with asyncio.timeout(BUDGET):
            found = await seller(request.app.state.pool, seller_id)
            if found is None:
                return refuse('denied', 403)
            organization, joined, current = found
            if revision is not None and revision != current:
                return refuse('stale_revision', 409)
            subject = organization or seller_id
            # Each part is awaited to its end, so none is left running after the answer.
            parts = await asyncio.gather(owners.released_sales(subject), owners.review_distribution(subject),
                                         owners.inspection(watch_id), return_exceptions=True)
        for part in parts:
            if isinstance(part, BaseException):
                raise part
        sales, reviews, inspection = parts
    except (Missing, TimeoutError, asyncpg.PostgresError, asyncpg.InterfaceError, OSError):
        return refuse('unavailable', 503)
    # Ratings come only from released sales; more ratings than sales means the parts disagree.
    if sum(reviews) > sales:
        return refuse('unavailable', 503)
    return JSONResponse({
        'schema_version': 'catalog-public-facts.v1', 'seller_id': str(seller_id),
        'organization_id': str(organization) if organization else None, 'watch_id': str(watch_id),
        'listing_revision': listing_revision, 'revision': current,
        'city': None, 'released_sales': sales,
        'joined_at': joined.astimezone(timezone.utc).isoformat(),
        'review_distribution': reviews, 'history': [], 'history_next_cursor': None,
        'inspection': inspection,
    }, headers=NO_STORE)

