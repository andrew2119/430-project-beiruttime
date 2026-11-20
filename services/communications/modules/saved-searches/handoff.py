"""Bound recipient fanout and recheck every match on the Catalog read surface."""

import asyncio
import os
import time
from uuid import UUID

import jwt
from asyncpg import LockNotAvailableError
from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts.comms.saved_searches.models import Publication
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from pydantic import StrictBool

from . import service


class BuyerAccess(Contract):
    subject_id: UUID
    buyer_access: StrictBool


class Catalog:
    def __init__(self, client, issuer, identity):
        self.client = client
        self.issuer = issuer
        self.identity = identity

    def headers(self, audience):
        key = os.getenv('BT_SERVICE_AUTH_PRIVATE_KEY')
        if not key:
            service.fail('unavailable', 503)
        now = int(time.time())
        token = jwt.encode(
            {'sub': 'communications', 'type': 'service', 'iss': self.issuer,
             'aud': audience, 'iat': now, 'exp': now + 60}, key, algorithm='RS256',
        )
        return {'Authorization': 'Bearer ' + token}

    async def request(self, path, body):
        return await self.read(self.client, 'catalog', 'POST', '/internal/v1/saved-searches/' + path, json=body)

    async def read(self, client, audience, method, path, **kwargs):
        if client is None:
            service.fail('unavailable', 503)
        response = await client.request(method, path, headers=self.headers(audience), **kwargs)
        if isinstance(response, Unavailable) or response.status_code != 200:
            service.fail('unavailable', 503)
        try:
            return response.json()
        except ValueError:
            service.fail('unavailable', 503)

    async def validate(self, criteria):
        return await self.request('validate', criteria.model_dump(mode='json'))

    async def verify_publication(self, publication):
        return await self.request('verify-publication', publication.model_dump(mode='json'))

    async def verify_handoff(self, publication):
        return await self.request('verify-handoff', publication.model_dump(mode='json'))

    async def match(self, publication, criteria, semantics, *, require_handoff=False):
        return await self.request('match', {
            'publication': publication.model_dump(mode='json'),
            'criteria': criteria.model_dump(mode='json'), 'semantics_revision': semantics,
            'require_handoff': require_handoff,
        })

    async def match_handoff(self, publication, criteria, semantics):
        return await self.match(publication, criteria, semantics, require_handoff=True)

    async def match_batch(self, publication, searches, require_handoff):
        return await self.request('match-batch', {
            'publication': publication.model_dump(mode='json'),
            'require_handoff': require_handoff,
            'searches': [
                {'criteria': criteria.model_dump(mode='json'), 'semantics_revision': semantics}
                for criteria, semantics in searches
            ],
        })

    async def buyer_access(self, owner):
        data = await self.read(
            self.identity, 'identity', 'GET', f'/internal/v1/saved-searches/recipients/{owner}/access',
        )
        access = BuyerAccess.model_validate(data)
        if access.subject_id != owner:
            service.fail('unavailable', 503)
        return access.buyer_access

    async def visible(self, listing_id, revision):
        return await self.request('visible', {'listing_id': str(listing_id), 'revision': revision})


async def advance(pool):
    async with unit_of_work(pool) as tx:
        row = await tx.fetchrow(
            """SELECT * FROM l22_search_publications WHERE NOT completed AND next_attempt_at <= now()
            ORDER BY next_attempt_at,occurrence_id LIMIT 1 FOR UPDATE SKIP LOCKED"""
        )
        if row is None:
            return
        # An eligible subscription can still be uncommitted. Retry the page without moving its cursor.
        if not await tx.fetchval(
            'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))', service.ELIGIBILITY_LOCK,
        ):
            return
        publication = Publication.model_validate(service.decoded(row['publication']))
        owners = await tx.fetch(
            """SELECT DISTINCT owner_id FROM l22_saved_searches WHERE state='saved' AND alerts_enabled
            AND eligible_at <= $2 AND ($1::uuid IS NULL OR owner_id > $1)
            ORDER BY owner_id LIMIT 8""", row['after_owner'], publication.published_at,
        )
        for owner in owners:
            await tx.execute(
                """INSERT INTO l22_search_publication_recipients(occurrence_id, owner_id)
                VALUES($1,$2) ON CONFLICT DO NOTHING""", publication.occurrence_id, owner['owner_id'],
            )
        cursor = owners[-1]['owner_id'] if owners else row['after_owner']
        await tx.execute(
            """UPDATE l22_search_publications SET after_owner=$2, completed=$3, next_attempt_at=now()
            WHERE occurrence_id=$1""", publication.occurrence_id, cursor, len(owners) < 8,
        )


async def deliver_next(pool, provider):
    async with unit_of_work(pool) as tx:
        row = await tx.fetchrow(
            """SELECT work.occurrence_id, work.owner_id, publication.publication
            FROM l22_search_publication_recipients AS work
            JOIN l22_search_publications AS publication USING (occurrence_id)
            WHERE work.next_attempt_at <= now()
            ORDER BY work.next_attempt_at, work.occurrence_id, work.owner_id
            LIMIT 1 FOR UPDATE OF work SKIP LOCKED"""
        )
        if row is None:
            return False
        occurrence, owner = row['occurrence_id'], row['owner_id']
        publication = Publication.model_validate(service.decoded(row['publication']))
        await tx.execute("SET LOCAL idle_in_transaction_session_timeout='8000'")
        try:
            async with tx.transaction():
                async with asyncio.timeout(service.DELIVERY_TIMEOUT):
                    await tx.execute(
                        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                        'saved-searches:' + str(owner),
                    )
                    await service.deliver(tx, owner, publication, provider, handoff=True)
        except (TimeoutError, LockNotAvailableError, PublicError):
            await tx.execute(
                """UPDATE l22_search_publication_recipients
                SET next_attempt_at=clock_timestamp()+interval '10 seconds'
                WHERE occurrence_id=$1 AND owner_id=$2""", occurrence, owner,
            )
        else:
            await tx.execute(
                """DELETE FROM l22_search_publication_recipients
                WHERE occurrence_id=$1 AND owner_id=$2""", occurrence, owner,
            )
        return True


async def run(app, stop):
    client = DependencyClient('catalog.saved-searches', os.getenv('CATALOG_API_URL', 'http://catalog:8000'),
                              timeout=.5, concurrency=6)
    provider = Catalog(client, app.state.settings.auth_issuer, getattr(app.state, 'identity', None))
    app.state.saved_search_catalog = provider
    try:
        while not stop.is_set():
            await advance(app.state.pool)
            if await deliver_next(app.state.pool, provider):
                continue
            try:
                await asyncio.wait_for(stop.wait(), timeout=1)
            except TimeoutError:
                pass
    finally:
        if getattr(app.state, 'saved_search_catalog', None) is provider:
            delattr(app.state, 'saved_search_catalog')
        await client.aclose()
