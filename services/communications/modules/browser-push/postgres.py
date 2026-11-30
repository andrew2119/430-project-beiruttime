"""Postgres adapter with the file store's session surface, over the service's shared pool."""
import re
from contextlib import asynccontextmanager
from contextvars import ContextVar
import asyncpg
from .service import Conflict, Pending

# The host binds the request's pool here before the service touches the store.
CURRENT_POOL: ContextVar = ContextVar('l20_push_pool', default=None)
PLACEHOLDER = re.compile(r'\?')


def numbered(sql):
    count = 0

    def number(_):
        nonlocal count
        count += 1
        return '$' + str(count)
    return PLACEHOLDER.sub(number, sql)


class PostgresStore:
    """Serializes on named advisory locks held for the whole session, never across a pool return."""

    @asynccontextmanager
    async def session(self, *keys):
        pool = CURRENT_POOL.get()
        if pool is None:
            raise Pending()
        try:
            async with pool.acquire() as connection:
                try:
                    for key in keys:
                        await connection.execute('SELECT pg_advisory_lock(hashtextextended($1,0))', key)
                    yield _PoolSession(connection)
                finally:
                    if keys:
                        try:
                            await connection.execute('SELECT pg_advisory_unlock_all()')
                        except (asyncpg.PostgresError, asyncpg.InterfaceError, OSError):
                            # A connection that cannot release its locks never returns to the pool.
                            connection.terminate()
        except asyncpg.UniqueViolationError:
            raise Conflict() from None
        except (asyncpg.QueryCanceledError, asyncpg.LockNotAvailableError, asyncpg.InterfaceError,
                asyncpg.PostgresConnectionError, asyncpg.AdminShutdownError, asyncpg.CrashShutdownError,
                asyncpg.CannotConnectNowError, asyncpg.TooManyConnectionsError, TimeoutError, OSError):
            raise Pending() from None


class _PoolSession:
    def __init__(self, connection):
        self.connection = connection

    async def one(self, sql, *args):
        return await self.connection.fetchrow(numbered(sql), *args)

    @asynccontextmanager
    async def begin(self):
        async with self.connection.transaction():
            yield self

    async def run(self, sql, *args):
        await self.connection.execute(numbered(sql), *args)
