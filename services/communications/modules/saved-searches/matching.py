"""Matches saved searches against the live public catalog and raises one notice per new publication."""
import asyncio
import time
from datetime import UTC, datetime, timedelta
from uuid import NAMESPACE_URL, UUID, uuid5

from bt_contracts.comms.saved_searches.models import Criteria, Publication
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.listing_facts import ABSENT

from . import service

SEMANTICS = 'catalog-search.v1'
FRESH_SECONDS = 30
KEPT = 2000
BATCH = 10
SKEW = timedelta(seconds=1)


def instant(value):
    try:
        moment = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except (AttributeError, ValueError):
        return None
    return moment if moment.tzinfo else None


def identifier(value):
    try:
        return UUID(value)
    except (AttributeError, TypeError, ValueError):
        return None


class CatalogProvider:
    """A search means what the catalog search means: a listing matches when that search returns it."""

    def __init__(self, facts):
        self.facts = facts
        self.kept = {}

    async def validate(self, criteria):
        return {'criteria': criteria, 'semantics_revision': SEMANTICS}

    async def results(self, criteria, after=None):
        """The newest public listings for the criteria, read no earlier than `after` when one is given."""
        key = criteria.model_dump_json()
        held = self.kept.get(key)
        if held and time.monotonic() - held[0] < FRESH_SECONDS and (after is None or held[1] >= after + SKEW):
            return held[2]
        started = datetime.now(UTC)
        items = await self.facts.search(**criteria.model_dump(exclude={'sort'}), sort='newest', limit=24)
        if items is None:
            raise ValueError('catalog unreadable')
        found = {item['id']: item for item in items}
        if len(self.kept) >= KEPT:
            self.kept.clear()
        self.kept[key] = (time.monotonic(), started, found)
        return found

    async def match(self, publication, criteria, semantics_revision):
        listed = str(publication.listing_id) in await self.results(criteria, publication.published_at)
        return {'occurrence_id': publication.occurrence_id, 'listing_id': publication.listing_id,
                'watch_id': publication.watch_id, 'revision': publication.revision,
                'semantics_revision': semantics_revision, 'matches': listed, 'currently_public': listed}

    async def visible(self, listing_id, source_revision):
        record = await self.facts.publication(str(listing_id))
        if record is None:
            raise ValueError('catalog unreadable')
        return record is not ABSENT


class Matching:
    """Walks every search that wants notices, a few at a time, and starts again at the end."""

    def __init__(self, pool, provider):
        self.pool = pool
        self.provider = provider
        self.after = UUID(int=0)

    async def check_due(self):
        async with self.pool.acquire() as conn:
            rows = await conn.fetch(
                "SELECT id,owner_id,criteria,eligible_at FROM l22_saved_searches "
                "WHERE state='saved' AND alerts_enabled AND id>$1 ORDER BY id LIMIT $2", self.after, BATCH)
        self.after = rows[-1]['id'] if len(rows) == BATCH else UUID(int=0)
        candidates = {}
        for row in rows:
            try:
                found = await self.provider.results(Criteria.model_validate(service.decoded(row['criteria'])))
            except (ValueError, PublicError):
                continue
            for listing, item in found.items():
                published = instant(item.get('published_at'))
                if published and published >= row['eligible_at'] and identifier(listing):
                    candidates[(row['owner_id'], listing, published)] = None
        delivered = 0
        for owner, listing, published in candidates:
            try:
                delivered += await self.deliver(owner, listing, published)
            except (ValueError, PublicError, TimeoutError):
                continue
        return delivered

    async def deliver(self, owner, listing, published):
        occurrence = uuid5(NAMESPACE_URL, f'saved-search:{listing}:{published.isoformat()}')
        async with self.pool.acquire() as conn:
            if await conn.fetchval('SELECT 1 FROM l22_match_deliveries WHERE owner_id=$1 AND occurrence_id=$2',
                                   owner, occurrence):
                return 0
            searches = await conn.fetch("SELECT criteria FROM l22_saved_searches WHERE owner_id=$1 "
                                        "AND state='saved' AND alerts_enabled ORDER BY id LIMIT 100", owner)
        record = await self.provider.facts.listing(listing)
        if not isinstance(record, dict) or identifier(record.get('physical_watch_id')) is None:
            return 0
        publication = Publication(occurrence_id=occurrence, listing_id=UUID(listing),
                                  watch_id=UUID(record['physical_watch_id']), revision=record.get('revision'),
                                  published_at=published, sample=record.get('is_demo') is True)
        # Read every result the owner needs before the transaction, which then only touches the database.
        for search in searches:
            await self.provider.results(Criteria.model_validate(service.decoded(search['criteria'])), published)
        async with asyncio.timeout(8):
            async with unit_of_work(self.pool, lock_key='saved-searches:' + str(owner)) as tx:
                await tx.execute("SET LOCAL idle_in_transaction_session_timeout='8000'")
                await service.deliver(tx, owner, publication, self.provider)
        return 1
