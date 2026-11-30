"""Durable optional delivery. Inbox remains the only notice authority."""
import asyncio
import hashlib
import json
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import UUID

MIGRATION = Path(__file__).with_name('migrations') / 'L20_0001_browser_push.sql'
KINDS = frozenset({'outbid', 'win', 'message', 'action_needed'})


class Denied(Exception):
    code = 'denied'


class UnsupportedPushService(Denied):
    code = 'unsupported_push_service'


class Conflict(Exception):
    code = 'stale_revision'


class Pending(Exception):
    code = 'unavailable'


@dataclass(frozen=True)
class Identity:
    actor: str
    session: str
    access_revision: int
    organization: str | None = None


class Store:
    """Module-local durable adapter over one private file; never a cache.

    The service reaches every store through the same small surface: `session(*keys)`
    serializes work on the given keys, `begin()` opens one transaction, and each
    transaction answers `one(sql, *args)` and `run(sql, *args)` with `?` placeholders.
    """
    _locks = {}

    def __init__(self, path):
        self.db = sqlite3.connect(path, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(MIGRATION.read_text())
        self.lock = self._locks.setdefault(str(Path(path).resolve()), asyncio.Lock())

    @contextmanager
    def transaction(self):
        self.db.execute('BEGIN IMMEDIATE')
        try:
            yield self.db
            self.db.execute('COMMIT')
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    @asynccontextmanager
    async def session(self, *keys):
        # One file has one writer at a time, so every serialized key shares the file's lock.
        if keys:
            async with self.lock:
                yield _FileSession(self)
        else:
            yield _FileSession(self)

    def close(self):
        self.db.close()


class _FileSession:
    def __init__(self, store):
        self.store = store

    async def one(self, sql, *args):
        # Drain the statement so a RETURNING write never stays open into the commit.
        rows = self.store.db.execute(sql, args).fetchall()
        return rows[0] if rows else None

    @asynccontextmanager
    async def begin(self):
        try:
            with self.store.transaction():
                yield self
        except sqlite3.IntegrityError:
            raise Conflict() from None

    async def run(self, sql, *args):
        self.store.db.execute(sql, args)


class BrowserPush:
    def __init__(self, store, current_identity, inbox, delivery, allowed_endpoint, protect, reveal):
        self.store, self.current_identity, self.inbox = store, current_identity, inbox
        self.delivery, self.allowed_endpoint = delivery, allowed_endpoint
        self.protect, self.reveal = protect, reveal

    async def bounded(self, call):
        try:
            return await asyncio.wait_for(call, timeout=3)
        except (TimeoutError, OSError):
            raise Pending() from None

    async def identity(self, credential):
        identity = await self.bounded(self.current_identity(credential))
        if not identity or identity.organization is not None:
            raise Denied()
        return identity

    async def current_notice(self, identity, notice_id):
        value = await self.bounded(self.inbox(identity, notice_id))
        if value is None:
            return None
        try:
            if value['schema_version'] != 'browser-push.inbox.v1' or type(value['available']) is not bool:
                raise ValueError()
            if not isinstance(value['recipient_id'], str) or not isinstance(value['kind'], str):
                raise ValueError()
            expires = datetime.fromisoformat(value['expires_at'])
            if expires.tzinfo is None or expires.utcoffset() != timezone.utc.utcoffset(expires):
                raise ValueError()
            return {'recipient_id': value['recipient_id'], 'available': value['available'],
                    'kind': value['kind'], 'expires_at': expires}
        except (KeyError, TypeError, ValueError):
            raise Pending() from None

    @staticmethod
    def capability(value):
        if not isinstance(value, str) or not 32 <= len(value) <= 256:
            raise Denied()
        return hashlib.sha256(value.encode()).hexdigest()

    @staticmethod
    def owns(row, identity, capability):
        return (row and row['capability'] == capability and row['actor'] == identity.actor
                and row['session'] == identity.session and row['access_revision'] == identity.access_revision)

    @staticmethod
    def keys(actor, device=None, operation=None):
        # Every writer takes its keys in this one order: actor, then device, then operation.
        keys = ['l20-push-actor:' + actor]
        if device is not None:
            keys.append('l20-push-device:' + device)
        if operation is not None:
            keys.append('l20-push-operation:' + operation)
        return keys

    async def command(self, credential, capability, body):
        identity = await self.identity(credential)
        cap = self.capability(capability)
        request = body.model_dump(mode='json')
        fingerprint = hashlib.sha256(json.dumps([request, identity.actor, identity.session, identity.access_revision], sort_keys=True).encode()).hexdigest()
        device, operation = str(body.device_id), str(body.operation_id)
        if body.action != 'revoke':
            if body.permission != 'granted' or body.subscription is None:
                raise Denied()
            if not self.allowed_endpoint(body.subscription.endpoint):
                raise UnsupportedPushService()
        async with self.store.session(*self.keys(identity.actor, device, operation)) as session:
            async with session.begin() as tx:
                if await tx.one('SELECT 1 FROM l20_push_revoked_sessions WHERE actor=? AND session=?', identity.actor, identity.session):
                    raise Denied()
                old = await tx.one('SELECT * FROM l20_push_devices WHERE id=?', device)
                prior = await tx.one('SELECT * FROM l20_push_receipts WHERE operation=?', operation)
                if prior:
                    if (prior['actor'], prior['session']) != (identity.actor, identity.session):
                        raise Denied()
                    if prior['fingerprint'] != fingerprint or not self.owns(old, identity, cap):
                        raise Conflict()
                    return json.loads(prior['result'])
                if old and old['capability'] != cap:
                    raise Denied()
                if old and not self.owns(old, identity, cap) and body.action != 'rebind':
                    raise Denied()
                revision = old['revision'] if old else 0
                if revision != body.expected_revision:
                    raise Conflict()
                if body.action == 'opt_in' and old and old['active']:
                    raise Conflict()
                active = body.action != 'revoke'
                revision += 1
                subscription = self.protect(body.subscription.model_dump_json()) if active else None
                # The write lands only on the revision read above, so a revocation that commits
                # in between (it holds only its own actor's key) turns this command into a conflict.
                written = await tx.one('''INSERT INTO l20_push_devices(id,capability,actor,session,access_revision,revision,active,subscription)
                    VALUES(?,?,?,?,?,?,?,?)
                    ON CONFLICT(id) DO UPDATE SET actor=excluded.actor,session=excluded.session,
                    access_revision=excluded.access_revision,revision=excluded.revision,
                    active=excluded.active,subscription=excluded.subscription
                    WHERE l20_push_devices.revision=?
                    RETURNING revision''',
                    device, cap, identity.actor, identity.session, identity.access_revision, revision, int(active), subscription,
                    revision - 1)
                if written is None:
                    raise Conflict()
                result = dict(schema_version='browser-push.v1', operation_id=operation, device_id=device,
                              state='active' if active else 'revoked', revision=revision)
                await tx.run('INSERT INTO l20_push_receipts(operation,actor,session,fingerprint,result) VALUES(?,?,?,?,?)',
                             operation, identity.actor, identity.session, fingerprint, json.dumps(result))
                return result

    async def lookup(self, credential, operation):
        identity = await self.identity(credential)
        async with self.store.session() as session:
            row = await session.one('SELECT * FROM l20_push_receipts WHERE operation=?', str(operation))
        if not row or (row['actor'], row['session']) != (identity.actor, identity.session):
            raise Denied()
        return json.loads(row['result'])

    async def device(self, credential, capability, device):
        identity = await self.identity(credential)
        async with self.store.session() as session:
            row = await session.one('SELECT * FROM l20_push_devices WHERE id=?', str(device))
        if not row:
            return dict(state='unbound', revision=0)
        if row['capability'] != self.capability(capability):
            raise Denied()
        # The capability holder may see the revision needed for an explicit rebind,
        # but no old identity or subscription is exposed.
        return dict(state='active' if self.owns(row, identity, row['capability']) and row['active'] else 'revoked', revision=row['revision'])

    async def revoke_session(self, actor, session):
        """Host calls before acknowledging logout or accepting identity change."""
        async with self.store.session(*self.keys(actor)) as held:
            async with held.begin() as tx:
                await tx.run('''INSERT INTO l20_push_revoked_sessions(actor,session) VALUES(?,?)
                    ON CONFLICT(actor,session) DO NOTHING''', actor, session)
                await tx.run('''UPDATE l20_push_devices SET active=0,subscription=NULL,revision=revision+1
                    WHERE actor=? AND session=? AND active=1''', actor, session)

    async def dispatch(self, credential, notice_id, device_id, now):
        """One worker adapter; stable delivery key, maximum three attempts."""
        UUID(notice_id)
        UUID(device_id)
        if now.tzinfo is None or now.utcoffset() != timezone.utc.utcoffset(now):
            raise ValueError('UTC required')
        identity = await self.identity(credential)
        # Serialize delivery with revocation: the actor key is held from the first check
        # to the last write. No transaction stays open across the Inbox read or the delivery
        # call, and the delivery port must honor its idempotency key when a response is lost.
        async with self.store.session(*self.keys(identity.actor, device_id)) as session:
            async with session.begin() as tx:
                if await tx.one('SELECT 1 FROM l20_push_revoked_sessions WHERE actor=? AND session=?', identity.actor, identity.session):
                    raise Denied()
                row = await tx.one('SELECT * FROM l20_push_devices WHERE id=?', device_id)
            if not row or not row['active'] or (row['actor'], row['session'], row['access_revision']) != (identity.actor, identity.session, identity.access_revision):
                raise Denied()
            notice = await self.current_notice(identity, notice_id)
            if not notice or notice['kind'] not in KINDS:
                raise Denied()
            if not notice['available'] or notice['recipient_id'] != identity.actor:
                raise Denied()
            if now >= notice['expires_at']:
                return 'expired'
            key = (notice_id, device_id, row['revision'])
            async with session.begin() as tx:
                prior = await tx.one('SELECT * FROM l20_push_deliveries WHERE notice=? AND device=? AND revision=?', *key)
                if prior and (prior['state'] == 'sent' or prior['attempts'] >= 3):
                    return prior['state']
                attempts = prior['attempts'] + 1 if prior else 1
                await tx.run('''INSERT INTO l20_push_deliveries(notice,device,revision,attempts,state) VALUES(?,?,?,?,?)
                    ON CONFLICT(notice,device,revision) DO UPDATE SET attempts=excluded.attempts,state=excluded.state''',
                    *key, attempts, 'pending')
            payload = {'schema_version': 'browser-push.v1', 'kind': 'notice'}
            delivery_key = hashlib.sha256(':'.join(map(str, key)).encode()).hexdigest()
            try:
                status = await self.bounded(self.delivery(json.loads(self.reveal(row['subscription'])), payload, delivery_key))
            except Pending:
                status = 'pending'
            state = 'sent' if status == 'sent' else 'pending' if status == 'pending' else 'failed'
            async with session.begin() as tx:
                if status in {'gone', 'denied'}:
                    await tx.run('''UPDATE l20_push_devices SET active=0,subscription=NULL,revision=revision+1
                        WHERE id=? AND revision=? AND actor=? AND session=?''', device_id, row['revision'], identity.actor, identity.session)
                await tx.run('UPDATE l20_push_deliveries SET state=? WHERE notice=? AND device=? AND revision=?', state, *key)
            return state

    async def destination(self, credential, notice_id):
        identity = await self.identity(credential)
        notice = await self.current_notice(identity, str(notice_id))
        if not notice or not notice['available'] or notice['recipient_id'] != identity.actor:
            raise Denied()
        return {'url': '/inbox'}
