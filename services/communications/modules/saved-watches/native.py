"""Run the saved-watch store against a request-scoped persistent transaction."""

import asyncio
import json
import os
import time
from datetime import datetime, timezone
from threading import RLock
from uuid import UUID

import jwt
from asyncpg import LockNotAvailableError, PostgresError
from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from pydantic import StrictBool

from .store import Failure, RecipientAccessUnavailable, Store, Watch, ending_occurrence


class Result:
    def __init__(self, rows):
        self.rows = rows

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return self.rows


class Transaction:
    """Translate the store's positional parameters and nested transaction boundaries."""

    def __init__(self, loop, connection):
        self.loop = loop
        self.connection = connection
        self.savepoint = None

    def call(self, awaitable):
        return asyncio.run_coroutine_threadsafe(awaitable, self.loop).result()

    async def query(self, statement, values):
        command = statement.lstrip().split(maxsplit=1)[0]
        if command == 'BEGIN':
            self.savepoint = self.connection.transaction()
            await self.savepoint.start()
        elif command == 'COMMIT':
            await self.savepoint.commit()
            self.savepoint = None
        elif command == 'ROLLBACK':
            await self.savepoint.rollback()
            self.savepoint = None
        else:
            chunks = statement.split('?')
            sql = chunks[0] + ''.join(f'${index}{chunk}' for index, chunk in enumerate(chunks[1:], 1))
            if command == 'SELECT':
                return Result(await self.connection.fetch(sql, *values))
            await self.connection.execute(sql, *values)
        return Result([])

    def execute(self, statement, values=()):
        return self.call(self.query(statement, values))


class RecipientAccess(Contract):
    subject_id: UUID
    personal_access: StrictBool


class Catalog:
    def __init__(self, transaction, client, identity, settings, owner):
        self.tx = transaction
        self.client = client
        self.identity = identity
        self.settings = settings
        self.owner = owner

    async def read(self, client, audience, method, path, body=None):
        key = os.getenv('BT_SERVICE_AUTH_PRIVATE_KEY')
        if not key or client is None:
            raise Failure('unavailable')
        now = int(time.time())
        token = jwt.encode(
            {'sub': 'communications', 'type': 'service', 'iss': self.settings.auth_issuer,
             'aud': audience, 'iat': now, 'exp': now + 60}, key, algorithm='RS256',
        )
        response = await client.request(method, path, json=body, headers={'Authorization': 'Bearer ' + token})
        if isinstance(response, Unavailable) or response.status_code != 200:
            raise Failure('unavailable')
        try:
            return response.json()
        except ValueError:
            raise Failure('unavailable') from None

    def authorize(self, actor, owner):
        if actor != owner:
            return False
        if self.owner is not None:
            return self.owner == owner
        try:
            subject = UUID(owner)
            access = RecipientAccess.model_validate(self.tx.call(self.read(
                self.identity, 'identity', 'GET', f'/internal/v1/saved-watches/recipients/{subject}/access',
            )))
        except (Failure, TimeoutError, ValueError):
            raise RecipientAccessUnavailable() from None
        if access.subject_id != subject:
            raise RecipientAccessUnavailable()
        return access.personal_access

    async def current_watch(self, watch_id):
        try:
            payload = await self.read(self.client, 'catalog', 'GET', '/internal/v1/saved-watches/' + watch_id)
            return Watch(**payload).validate()
        except TypeError:
            raise Failure('unavailable') from None

    def watch(self, watch_id):
        return self.tx.call(self.current_watch(watch_id))

    def price_occurrences(self, watch_id, after, through, limit):
        return self.tx.call(self.read(
            self.client, 'catalog', 'POST', f'/internal/v1/saved-watches/{watch_id}/price-activity',
            {'after': after, 'through': through, 'limit': limit},
        ))

    def deliver(self, notice):
        try:
            self.tx.call(self.persist_notice(notice))
        except PostgresError:
            raise Failure('unavailable') from None

    async def persist_notice(self, notice):
        # Roll back a rejected notice insert before recording its failed attempt.
        async with self.tx.connection.transaction():
            await self.tx.connection.execute(
                """INSERT INTO l22_watch_notices(notice_id,owner,payload) VALUES($1,$2,$3::jsonb)
                ON CONFLICT(notice_id) DO NOTHING""",
                notice['notice_id'], notice['owner_id'], json.dumps(notice),
            )

    def recovery_assignment(self, notice_id):
        try:
            operator = UUID(os.getenv('BT_SAVED_WATCH_OPERATOR_ID', ''))
            escalation = UUID(os.getenv('BT_SAVED_WATCH_ESCALATION_OPERATOR_ID', ''))
        except ValueError:
            raise Failure('unavailable') from None
        if not operator.int or not escalation.int or operator == escalation:
            raise Failure('unavailable')
        return str(operator), str(escalation)

    def authorize_recovery(self, actor, operator, notice_id):
        return False


class PersistentStore(Store):
    activity_kinds = frozenset({'price'})
    activity_revision_field = 'price_through_revision'

    def __init__(self, db, providers):
        self.db = db
        self.providers = providers
        self.lock = RLock()


    def on_ending_opt_in(self, owner, source, revision):
        at = datetime.now(timezone.utc)
        event = ending_occurrence(source, at)
        if event:
            notice_id = json.dumps([owner, source.watch_id, 'ending', event['event_id']], separators=(',', ':'))
            self.db.execute(
                """INSERT INTO l22_outbox
                (notice_id,owner,watch,kind,source_revision,save_revision,occurred_at,scheduled_end,sample)
                VALUES(?,?,?,'ending',?,?,?,?,?) ON CONFLICT DO NOTHING""",
                (notice_id, owner, source.watch_id, event['revision'], revision,
                 event['occurred_at'], source.scheduled_end, int(event['sample'])),
            )
        elif source.edit_pending or source.withdrawal_pending:
            # The current read can mask timing while reconciliation is open.
            self.db.execute(
                """UPDATE l22_watch_occurrences SET after_owner='',completed=false
                WHERE watch=? AND kind='ending' AND scheduled_end::timestamptz>?
                AND (completed OR after_owner>=?)""",
                (source.watch_id, at, owner),
            )


    def observation_baseline(self, watch_id):
        return self.db.execute(
            'SELECT * FROM l22_price_observations WHERE watch=?', (watch_id,),
        ).fetchone() or super().observation_baseline(watch_id)

    def retain_observation(self, source, snapshot, through):
        self.db.execute(
            '''INSERT INTO l22_price_observations VALUES(?,?,?) ON CONFLICT(watch)
            DO UPDATE SET revision=excluded.revision,snapshot=excluded.snapshot''',
            (source.watch_id, through, snapshot),
        )

    def activity_through(self, batch, after, through):
        end = batch.get(self.activity_revision_field) if isinstance(batch, dict) else None
        return end if type(end) is int and after < end <= through else None

    def read_activity(self, watch_id, after, through, limit):
        return self.providers.price_occurrences(watch_id, after, through, limit)

    def same_revision(self, previous, current):
        # Availability is owned by Orders and may change at the same listing revision.
        before, after = json.loads(previous), json.loads(current)
        for snapshot in (before, after):
            snapshot.pop('status')
            snapshot.pop('bid_sequence')
            snapshot.pop('scheduled_end')
            snapshot.pop('cancelled')
            snapshot.pop('edit_pending', None)
            snapshot.pop('withdrawal_pending', None)
            snapshot.setdefault('withdrawn', False)
        if before['title'] is None or after['title'] is None:
            for snapshot in (before, after):
                snapshot.pop('title')
                snapshot.pop('price_minor')
        return before == after

    def queue_occurrences(self, source, occurrences):
        if not occurrences:
            return
        self.db.execute(
            """INSERT INTO l22_watch_occurrences(watch,kind,event_id,payload,scheduled_end)
            SELECT ?, item->>'kind', item->>'event_id', item, ?
            FROM jsonb_array_elements(?::jsonb) AS item
            ON CONFLICT (watch,kind,event_id) DO NOTHING""",
            (source.watch_id, source.scheduled_end, json.dumps(occurrences)),
        )


async def fanout(tx, watch=None):
    work = await tx.fetchrow(
        """SELECT * FROM l22_watch_occurrences WHERE NOT completed AND ($1::text IS NULL OR watch=$1)
        ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED""", watch,
    )
    if work is None:
        return
    event = json.loads(work['payload'])
    page_size = 32
    subscribers = await tx.fetch(
        """WITH page AS (
            SELECT owner,watch,source_revision FROM l22_alert_subscriptions
            WHERE watch=$1 AND kind=$2 AND owner>$3 ORDER BY owner LIMIT $5
        )
        SELECT page.owner, save.revision,
            (save.saved=1 AND ($2='ending' OR page.source_revision<$4)) AS eligible
        FROM page LEFT JOIN l22_saves AS save USING(owner,watch) ORDER BY page.owner""",
        work['watch'], work['kind'], work['after_owner'], event['revision'], page_size,
    )
    await tx.executemany(
        """INSERT INTO l22_outbox
        (notice_id,owner,watch,kind,source_revision,save_revision,occurred_at,scheduled_end,sample)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING""",
        [
            (json.dumps([row['owner'], work['watch'], work['kind'], work['event_id']], separators=(',', ':')),
             row['owner'], work['watch'], work['kind'], event['revision'], row['revision'],
             event['occurred_at'], work['scheduled_end'] if work['kind'] == 'ending' else None, int(event['sample']))
            for row in subscribers if row['eligible']
        ],
    )
    await tx.execute(
        'UPDATE l22_watch_occurrences SET after_owner=$2,completed=$3 WHERE id=$1',
        work['id'], subscribers[-1]['owner'] if subscribers else work['after_owner'], len(subscribers) < page_size,
    )


class Runtime:
    def __init__(self, app, client):
        self.app = app
        self.client = client
        self.loop = asyncio.get_running_loop()

    def invoke(self, method, owner, *args):
        return asyncio.run_coroutine_threadsafe(
            self.execute(owner, method, *args), self.loop,
        ).result()

    async def execute(self, owner, method, *args):
        if method == 'listing':
            return await self.listing(owner, *args)
        if method == 'dispatch':
            return await self.dispatch(owner, *args)
        watch = args[2] if method in {'save', 'record'} else args[0] if method == 'observe' else None
        try:
            async with unit_of_work(self.app.state.pool, lock_key=watch_lock(watch) if watch else None) as tx:
                if method == 'save':
                    await tx.execute(
                        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                        'saved-watches:operation:' + owner + ':' + args[3]['operation_id'],
                    )
                return await self.apply(tx, owner, method, *args)
        except LockNotAvailableError:
            raise Failure('unavailable') from None

    async def listing(self, owner, actor, recipient, offset, limit):
        if not actor or actor != owner or recipient != owner:
            raise Failure('denied')
        if type(offset) is not int or type(limit) is not int or not 0 <= offset <= 100000 or not 1 <= limit <= 50:
            raise Failure('invalid')
        state = self.app.state
        async with state.pool.acquire(timeout=2) as tx:
            async with tx.transaction(isolation='repeatable_read', readonly=True):
                rows = await tx.fetch(
                    """SELECT save.*, source.revision AS observed_revision, source.snapshot
                    FROM l22_saves AS save LEFT JOIN l22_observed_sources AS source USING(watch)
                    WHERE owner=$1 AND saved=1 ORDER BY watch LIMIT $2 OFFSET $3""", owner, limit, offset,
                )
                total = await tx.fetchval('SELECT count(*) FROM l22_saves WHERE owner=$1 AND saved=1', owner)
        provider = Catalog(None, self.client, None, state.settings, owner)
        store = PersistentStore(None, provider)
        items = []
        for row in rows:
            status, title, price = 'unavailable', None, None
            try:
                source = await provider.current_watch(row['watch'])
                known_revision = row['observed_revision']
                if source.watch_id != row['watch'] or (known_revision is not None and (
                    source.revision < known_revision or (
                        source.revision == known_revision
                        and not store.same_revision(row['snapshot'], json.dumps(source.__dict__))
                    )
                )):
                    raise Failure('unavailable')
                status, title, price = source.status, source.title, source.price_minor
            except (Failure, TimeoutError):
                pass
            items.append(dict(watch_id=row['watch'], revision=row['revision'], saved=True,
                              alerts=json.loads(row['alerts']), status=status, title=title, price_minor=price))
        return dict(items=items, total=total, offset=offset, limit=limit)

    async def dispatch(self, owner, now, limit):
        pool = self.app.state.pool
        rows = await pool.fetch(
            """(SELECT notice_id,watch FROM l22_outbox
                WHERE delivered=0 AND attempts<5 AND ($1::text IS NULL OR owner=$1)
                ORDER BY attempted_at,notice_id LIMIT $2)
            UNION ALL
            (SELECT o.notice_id,o.watch FROM l22_outbox o LEFT JOIN l22_recovery r USING(notice_id)
                WHERE o.delivered=0 AND o.attempts>=5 AND r.notice_id IS NULL AND ($1::text IS NULL OR o.owner=$1)
                ORDER BY o.attempted_at,o.notice_id LIMIT $2)""", owner, limit,
        )
        for row in rows:
            try:
                async with unit_of_work(pool, lock_key=watch_lock(row['watch'])) as tx:
                    await self.apply(tx, owner, 'dispatch', now, 1, owner=owner, notice_id=row['notice_id'])
            except LockNotAvailableError:
                continue
        if owner is None:
            async with unit_of_work(pool) as tx:
                await self.apply(tx, None, 'advance_recovery', now, limit)

    async def apply(self, tx, recipient, method, *args, **kwargs):
        transaction = Transaction(self.loop, tx)
        state = self.app.state
        store = PersistentStore(transaction, Catalog(
            transaction, self.client, getattr(state, 'identity', None), state.settings, recipient,
        ))
        callback = getattr(store, method)
        # Wait for the worker to release the connection before returning it to the pool.
        task = asyncio.create_task(asyncio.to_thread(callback, *args, **kwargs))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            await task
            raise


def watch_lock(watch):
    return 'saved-watches:watch:' + watch


async def run(app, stop):
    client = DependencyClient('catalog.saved-watches', os.getenv('CATALOG_API_URL', 'http://catalog:8000'),
                              timeout=.5, concurrency=4)
    runtime = Runtime(app, client)
    app.state.saved_watches_runtime = runtime
    cursor = ''
    try:
        while not stop.is_set():
            pool = app.state.pool
            watch = await pool.fetchval(
                'SELECT watch FROM l22_watch_occurrences WHERE NOT completed ORDER BY id LIMIT 1',
            )
            if watch is not None:
                try:
                    async with unit_of_work(pool, lock_key=watch_lock(watch)) as tx:
                        await fanout(tx, watch)
                except LockNotAvailableError:
                    pass
            now = datetime.now(timezone.utc).isoformat()
            rows = await pool.fetch('SELECT watch FROM l22_sources WHERE watch>$1 ORDER BY watch LIMIT 4', cursor)
            for row in rows:
                try:
                    await runtime.execute(None, 'observe', row['watch'], now)
                except (Failure, TimeoutError):
                    continue
            cursor = rows[-1]['watch'] if len(rows) == 4 else ''
            await runtime.dispatch(None, now, 4)
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass
    finally:
        if getattr(app.state, 'saved_watches_runtime', None) is runtime:
            delattr(app.state, 'saved_watches_runtime')
        await client.aclose()
