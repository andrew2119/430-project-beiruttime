"""Run the coordinator on the caller's serialized PostgreSQL transaction."""
import asyncio
import re

from uuid import UUID

from .scope import organization_scope
from .store import Store


class Result:
    def __init__(self, rows, count):
        self.rows = rows
        self.rowcount = count

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return self.rows


class Connection:
    """Bounded synchronous policy bridge; all database work stays on its event loop."""
    schema_managed = True

    def __init__(self, tx, loop):
        self.tx, self.loop = tx, loop

    def execute(self, sql, args=()):
        if sql in {'BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK'}:
            return Result([], 0)  # The enclosing unit of work owns commit and rollback.
        for table in ('requests', 'outbox', 'inbox', 'retention'):
            sql = re.sub(r'\b' + table + r'\b', 'identity_data_' + table, sql)
        sql = re.sub(r"json_extract\(body, '\$\.([\w.-]+)'\)",
                     lambda match: "(body::jsonb #>> '{" + match[1].replace('.', ',') + "}')", sql)
        parts = sql.split('?')
        sql = ''.join(part + (f'${i+1}' if i < len(parts)-1 else '') for i, part in enumerate(parts))

        async def query():
            if sql.lstrip().upper().startswith('SELECT'):
                rows = await self.tx.fetch(sql, *args)
                return Result(rows, len(rows))
            status = await self.tx.execute(sql, *args)
            return Result([], int(status.rsplit(' ', 1)[-1]))

        return asyncio.run_coroutine_threadsafe(query(), self.loop).result()


async def invoke(tx, method, args, *, operator, operator_verified=False, source_work=False):
    store = Store.__new__(Store)
    store.db = Connection(tx, asyncio.get_running_loop())
    # Source receipts use the accepted request scope under the same account lock.
    store.delivery_counts_attempts = True
    actor, subject, selected = args[:3] if method == 'page' else args[1:4]
    if (selected is not None and method not in {'expired_files', 'remove_file_ack'}
            and not (method in {'acknowledge', 'recover_dispatch'} and source_work)):
        await organization_scope(tx, UUID(subject), selected)
    store.authority = lambda caller, owner, organization: caller == actor == subject == owner and organization == selected
    store.responsible_operator = lambda *scope: operator
    store.operator_authority = lambda *scope: operator_verified
    return await asyncio.to_thread(getattr(store, method), *args)
