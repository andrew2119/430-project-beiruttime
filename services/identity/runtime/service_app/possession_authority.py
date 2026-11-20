"""Resolve private possession bindings from their owning services."""
import asyncio
import logging
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

from asyncpg import InterfaceError, PostgresError
from bt_bulkheads import Unavailable
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work


def unavailable():
    return PublicError('unavailable', 'Current listing authority is unavailable.', status=503)


logger = logging.getLogger(__name__)


async def read(client, path, headers, *, method='GET', **kwargs):
    response = await client.request(method, path, headers=headers, **kwargs)
    if isinstance(response, Unavailable):
        raise unavailable()
    if response.status_code in {401, 403, 404}:
        return response.status_code, None
    if response.status_code != 200:
        raise unavailable()
    try:
        facts = response.json()
    except ValueError:
        raise unavailable() from None
    if not isinstance(facts, dict):
        raise unavailable()
    return 200, facts


class ListingPossessionAuthority:
    def __init__(self, catalog, orders, *, service_headers=None, command_pool=None):
        self.catalog = catalog
        self.orders = orders
        self.service_headers = service_headers
        self.command_pool = command_pool

    async def release(self, client, domain, path, request_id):
        try:
            response = await client.request('DELETE', path, headers={
                **self.service_headers(domain), 'X-Request-ID': request_id,
            })
        except (OSError, TimeoutError):
            return False
        return not isinstance(response, Unavailable) and response.status_code == 204

    async def recover(self, reservation=None):
        async with unit_of_work(self.command_pool) as tx:
            row = await tx.fetchrow("""SELECT id,request_id,orders_released FROM identity_possession_reservation_releases
                WHERE ($1::uuid IS NOT NULL AND id=$1) OR ($1 IS NULL AND retry_at<=clock_timestamp())
                ORDER BY retry_at,id LIMIT 1 FOR UPDATE SKIP LOCKED""", reservation)
            if row is None:
                return
            path = f"/internal/v1/possession-reservations/{row['id']}"
            orders_released = row['orders_released'] or await self.release(
                self.orders, 'orders', path, row['request_id'])
            if orders_released and await self.release(self.catalog, 'catalog', path, row['request_id']):
                await tx.execute('DELETE FROM identity_possession_reservation_releases WHERE id=$1', row['id'])
            else:
                await tx.execute("""UPDATE identity_possession_reservation_releases
                    SET orders_released=$2,retry_at=clock_timestamp()+interval '5 seconds' WHERE id=$1""",
                    row['id'], orders_released)

    @asynccontextmanager
    async def durable_command(self, request, actor, listing):
        if self.service_headers is None or self.command_pool is None:
            raise unavailable()
        reservation = uuid4()
        request_id = request.state.request_id
        # Commit the release record before any source can acquire the reservation.
        async with unit_of_work(self.command_pool) as tx:
            await tx.execute("""INSERT INTO identity_possession_reservation_releases(id,request_id,retry_at)
                VALUES($1,$2,clock_timestamp()+interval '5 seconds')""", reservation, request_id)
        try:
            async with unit_of_work(self.command_pool) as tx:
                # Keep this lock on the transaction that writes the proof.
                if not await tx.fetchval("""SELECT 1 FROM identity_possession_reservation_releases
                    WHERE id=$1 FOR UPDATE""", reservation):
                    raise unavailable()
                try:
                    async with asyncio.timeout(2):
                        facts = await self.acquire(request, actor, listing, reservation)
                except (TimeoutError, OSError):
                    raise unavailable() from None
                yield tx, facts
        finally:
            try:
                await self.recover(reservation)
            except (InterfaceError, PostgresError, OSError, TimeoutError):
                logger.warning('possession.reservation_release_pending')

    async def reserve(self, client, domain, path, request_id, binding):
        return await read(client, path, {
            **self.service_headers(domain), 'X-Request-ID': request_id,
        }, method='PUT', json=binding)

    async def acquire(self, request, actor, listing, reservation):
        request_id = request.state.request_id
        binding = {'subject_id': str(actor), 'listing_id': str(listing)}
        status, record = await self.reserve(
            self.catalog, 'catalog',
            f'/internal/v1/possession-reservations/{reservation}', request_id, binding,
        )
        if status in {403, 404}:
            raise PublicError('forbidden', 'Current personal listing ownership is required.', status=403)
        if status != 200:
            raise unavailable()
        if (record.get('reservation_id') != str(reservation) or record.get('subject_id') != str(actor)
                or record.get('organization_id', False) is not None):
            raise unavailable()
        watch, revision, listing_status = self.listing_binding(record, listing)
        status, availability = await self.reserve(
            self.orders, 'orders',
            f'/internal/v1/possession-reservations/{reservation}', request_id,
            {**binding, 'watch_id': str(watch)},
        )
        if status != 200 or availability.get('reservation_id') != str(reservation):
            raise unavailable()
        registered = availability.get('registered')
        if (type(registered) is not bool or (not registered and listing_status != 'draft')
                or availability.get('subject_id') != str(actor)
                or availability.get('watch_id') != str(watch)
                or availability.get('listing_id') != str(listing)):
            raise unavailable()
        watch_revision = self.watch_revision(availability, watch, listing) if registered else 1
        return self.facts(actor, watch, revision, watch_revision)

    async def current_for_request(self, request, actor, listing):
        headers = {'X-Request-ID': request.state.request_id}
        seller_headers = {**headers, 'Authorization': request.headers.get('Authorization', '')}
        path = f'/v1/seller/listings/{listing}'
        status, record = await read(self.catalog, path, seller_headers)
        if status != 200:
            raise PublicError('forbidden', 'Current personal listing ownership is required.', status=403)
        watch, revision, listing_status = self.listing_binding(record, listing)
        status, availability = await read(self.orders, f'/v1/watches/{watch}/availability', headers)
        if status == 404 and listing_status == 'draft':
            watch_revision = 1
        elif status == 200:
            watch_revision = self.watch_revision(availability, watch, listing)
        else:
            raise unavailable()

        status, confirmed = await read(self.catalog, path, seller_headers)
        binding = ('id', 'physical_watch_id', 'revision', 'status', 'seller_type')
        if status != 200 or any(confirmed.get(key) != record[key] for key in binding):
            raise unavailable()
        return self.facts(actor, watch, revision, watch_revision)

    @staticmethod
    def listing_binding(record, listing):
        try:
            watch = UUID(record['physical_watch_id'])
            revision = record['revision']
            listing_status = record['status']
            if (record['id'] != str(listing) or type(revision) is not int or revision < 1
                    or not isinstance(listing_status, str)):
                raise ValueError
        except (KeyError, TypeError, ValueError, AttributeError):
            raise unavailable() from None
        if record.get('seller_type') != 'private':
            raise PublicError('forbidden', 'Current personal listing ownership is required.', status=403)

        return watch, revision, listing_status

    @staticmethod
    def watch_revision(availability, watch, listing):
        if (availability.get('watch_id') != str(watch) or availability.get('listing_id') != str(listing)
                or type(availability.get('revision')) is not int or availability['revision'] < 1):
            raise unavailable()
        return availability['revision']

    @staticmethod
    def facts(actor, watch, revision, watch_revision):
        return dict(subject_id=str(actor), organization_id=None, seller_status='approved',
                    watch_id=str(watch), watch_revision=watch_revision, listing_revision=revision)
