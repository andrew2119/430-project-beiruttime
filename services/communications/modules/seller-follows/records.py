"""Durable personal follows and new-publication notices, kept in the service database."""
import asyncio
import hashlib
import json
from datetime import datetime
from uuid import NAMESPACE_URL, UUID, uuid5

from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.listing_facts import ABSENT

VERSION = 'seller-follows.v1'
FOLLOW_LIMIT = 500
PAGE = 50
MESSAGES = {
    'stale_revision': 'This changed elsewhere. Reload and try again. / تغيّر هذا في مكان آخر. أعد التحميل وحاول مجدداً.',
    'operation_conflict': 'Use the original action reference. / استخدم مرجع الإجراء الأصلي.',
    'unavailable': 'Unavailable. Retry the same action. / غير متاح. أعد محاولة الإجراء نفسه.',
    'denied': 'Access denied. / الوصول مرفوض.',
    'follow_limit': 'Unfollow a seller before following another. / ألغِ متابعة بائع قبل متابعة آخر.',
}
STATUSES = {'stale_revision': 409, 'operation_conflict': 409, 'unavailable': 404, 'denied': 403, 'follow_limit': 422}


def fail(code, status=None):
    raise PublicError(code, MESSAGES[code], status=status or STATUSES[code])


def decoded(value):
    return json.loads(value) if isinstance(value, str) else value


def instant(value):
    try:
        moment = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except (AttributeError, ValueError):
        return None
    return moment if moment.tzinfo else None


def stamp(value):
    return value.isoformat() if value else None


async def seller_facts(facts, seller):
    """The public name and kind of a seller, or None when the seller cannot be confirmed as public."""
    profile = await facts.profile(seller)
    if isinstance(profile, dict) and profile.get('state') == 'ready':
        identity = profile.get('identity')
        if isinstance(identity, dict) and isinstance(identity.get('name'), str):
            return {'name': identity['name'], 'kind': identity.get('kind')}
    # A seller with a watch on sale is public: its listing names it.
    items = await facts.search(seller_id=seller, limit=1)
    if items:
        detail = await facts.watch(items[0]['id'])
        listed = detail.get('seller') if isinstance(detail, dict) else None
        if isinstance(listed, dict) and listed.get('id') == seller and isinstance(listed.get('display_name'), str):
            return {'name': listed['display_name'], 'kind': listed.get('kind')}
    return None


async def withdrawn(facts, seller):
    """True only when Identity refuses the name and no watch on sale names the seller."""
    return await facts.profile(seller) is ABSENT and await facts.search(seller_id=seller, limit=1) == []


class SellerFollows:
    def __init__(self, pool, facts):
        self.pool = pool
        self.facts = facts

    def work(self, actor):
        return unit_of_work(self.pool, lock_key='seller-follows:' + str(actor))

    @staticmethod
    def digest(command):
        return hashlib.sha256(json.dumps(command.model_dump(mode='json'), sort_keys=True).encode()).hexdigest()

    @staticmethod
    async def prior(conn, actor, operation, hashed):
        row = await conn.fetchrow('SELECT request_hash,receipt FROM l22_follow_operations '
                                  'WHERE actor_id=$1 AND operation_id=$2', actor, operation)
        if row is None:
            return None
        if row['request_hash'] != hashed:
            fail('operation_conflict')
        return decoded(row['receipt'])

    @staticmethod
    async def retain(conn, actor, operation, hashed, receipt):
        await conn.execute('INSERT INTO l22_follow_operations(actor_id,operation_id,request_hash,receipt) '
                           'VALUES($1,$2,$3,$4::jsonb)', actor, operation, hashed, json.dumps(receipt))

    async def hidden(self, sellers):
        """The sellers whose kept name may no longer be shown. A seller not answered in time is not among them."""
        tasks = {seller: asyncio.create_task(withdrawn(self.facts, str(seller))) for seller in set(sellers)}
        if not tasks:
            return set()
        done, waiting = await asyncio.wait(tasks.values(), timeout=2.5)
        for task in waiting:
            task.cancel()
        await asyncio.gather(*tasks.values(), return_exceptions=True)
        return {seller for seller, task in tasks.items() if task in done and not task.exception() and task.result()}

    @staticmethod
    def result(seller, row, hidden=()):
        facts = decoded(row['facts']) if row and seller not in hidden else {}
        return {'seller_id': str(seller), 'following': bool(row and row['following']),
                'alerts_enabled': bool(row and row['alerts']), 'revision': row['revision'] if row else 0,
                'name': facts.get('name'), 'kind': facts.get('kind')}

    async def command(self, actor, command):
        if actor != command.actor_id or command.organization_id is not None:
            fail('denied')
        operation, seller, hashed = command.operation_id, command.seller_id, self.digest(command)
        async with self.pool.acquire() as conn:
            retained = await self.prior(conn, actor, operation, hashed)
        if retained:
            return retained
        # Read before taking the lock: no other service is called inside the transaction.
        public = await seller_facts(self.facts, str(seller)) if command.following else None
        async with self.work(actor) as conn:
            retained = await self.prior(conn, actor, operation, hashed)
            if retained:
                return retained
            row = await conn.fetchrow('SELECT * FROM l22_follows WHERE actor_id=$1 AND seller_id=$2 FOR UPDATE',
                                      actor, seller)
            revision = row['revision'] if row else 0
            if command.expected_revision != revision:
                fail('stale_revision')
            was_following = bool(row and row['following'])
            if command.following and not was_following:
                if public is None:
                    fail('unavailable')
                count = await conn.fetchval('SELECT count(*) FROM l22_follows WHERE actor_id=$1 AND following', actor)
                if count >= FOLLOW_LIMIT:
                    fail('follow_limit')
            alerts = command.following and command.alerts_enabled
            # A notice period starts when notices are turned on and survives later edits while they stay on.
            restart = not (alerts and was_following and row['alerts'])
            facts = public or (decoded(row['facts']) if row else {})
            await conn.execute(
                'INSERT INTO l22_follows(actor_id,seller_id,following,alerts,revision,facts,since) '
                'VALUES($1,$2,$3,$4,$5,$6::jsonb,clock_timestamp()) '
                'ON CONFLICT(actor_id,seller_id) DO UPDATE SET following=$3,alerts=$4,revision=$5,facts=$6::jsonb,'
                'since=CASE WHEN $7 THEN clock_timestamp() ELSE l22_follows.since END,updated_at=clock_timestamp()',
                actor, seller, command.following, alerts, revision + 1, json.dumps(facts), restart)
            result = {'seller_id': str(seller), 'following': command.following, 'alerts_enabled': alerts,
                      'revision': revision + 1}
            receipt = {'schema_version': VERSION, 'operation_id': str(operation), 'actor_id': str(actor),
                       'organization_id': None, 'seller_id': str(seller), 'state': 'accepted',
                       'revision': revision + 1, 'result': result}
            await self.retain(conn, actor, operation, hashed, receipt)
        return receipt

    async def operation(self, actor, operation):
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow('SELECT receipt FROM l22_follow_operations '
                                      'WHERE actor_id=$1 AND operation_id=$2', actor, operation)
        if row is None:
            fail('unavailable')
        return decoded(row['receipt'])

    async def status(self, actor, seller):
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow('SELECT * FROM l22_follows WHERE actor_id=$1 AND seller_id=$2', actor, seller)
        return self.result(seller, row, await self.hidden([seller] if row else []))

    async def page(self, actor, page):
        async with self.pool.acquire() as conn:
            async with conn.transaction(isolation='repeatable_read', readonly=True):
                total = await conn.fetchval('SELECT count(*) FROM l22_follows WHERE actor_id=$1 AND following', actor)
                rows = await conn.fetch(
                    'SELECT * FROM l22_follows WHERE actor_id=$1 AND following '
                    'ORDER BY seller_id LIMIT $2 OFFSET $3', actor, PAGE, page * PAGE)
        hidden = await self.hidden(row['seller_id'] for row in rows)
        return {'items': [self.result(row['seller_id'], row, hidden) for row in rows], 'total': total, 'page': page,
                'page_size': PAGE}

    async def notices(self, actor, page):
        async with self.pool.acquire() as conn:
            async with conn.transaction(isolation='repeatable_read', readonly=True):
                counts = await conn.fetchrow(
                    'SELECT count(*) AS total, count(*) FILTER (WHERE read_at IS NULL) AS unread '
                    'FROM l22_follow_notices WHERE actor_id=$1 AND cleared_at IS NULL', actor)
                rows = await conn.fetch(
                    'SELECT * FROM l22_follow_notices WHERE actor_id=$1 AND cleared_at IS NULL '
                    'ORDER BY occurred_at DESC,id LIMIT $2 OFFSET $3', actor, PAGE, page * PAGE)
        hidden = await self.hidden(row['seller_id'] for row in rows)
        items = [{'id': str(row['id']), 'watch': row['listing_id'], 'seller_id': str(row['seller_id']),
                  'title': decoded(row['detail']).get('title'), 'seller_name': None if row['seller_id'] in hidden else decoded(row['detail']).get('seller_name'),
                  'occurred': stamp(row['occurred_at']), 'sample': row['sample'], 'read_at': stamp(row['read_at']),
                  'cleared_at': None, 'notice_revision': row['notice_revision']} for row in rows]
        return {'items': items, 'total': counts['total'], 'unread': counts['unread'], 'page': page, 'page_size': PAGE}

    async def notice_command(self, actor, command):
        if actor != command.actor_id or command.organization_id is not None:
            fail('denied')
        operation, hashed = command.operation_id, self.digest(command)
        async with self.work(actor) as conn:
            retained = await self.prior(conn, actor, operation, hashed)
            if retained:
                return retained
            row = await conn.fetchrow('SELECT * FROM l22_follow_notices WHERE id=$1 AND actor_id=$2 FOR UPDATE',
                                      command.notice_id, actor)
            if row is None:
                fail('unavailable')
            if row['notice_revision'] != command.expected_revision:
                fail('stale_revision')
            column = 'read_at' if command.action == 'read' else 'cleared_at'
            changed = await conn.fetchrow(
                f'UPDATE l22_follow_notices SET {column}=COALESCE({column},clock_timestamp()),'
                'notice_revision=notice_revision+1 WHERE id=$1 AND actor_id=$2 RETURNING *', command.notice_id, actor)
            receipt = {'schema_version': VERSION, 'operation_id': str(operation), 'actor_id': str(actor),
                       'organization_id': None, 'notice_id': str(command.notice_id), 'state': 'accepted',
                       'revision': changed['notice_revision'], 'read_at': stamp(changed['read_at']),
                       'cleared_at': stamp(changed['cleared_at'])}
            await self.retain(conn, actor, operation, hashed, receipt)
        return receipt

    async def destination(self, actor, notice):
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow('SELECT listing_id,seller_id FROM l22_follow_notices '
                                      'WHERE actor_id=$1 AND id=$2', actor, notice)
        if row is None:
            fail('unavailable')
        detail = await self.facts.watch(row['listing_id'])
        seller = detail.get('seller') if isinstance(detail, dict) else None
        if not isinstance(seller, dict) or seller.get('id') != str(row['seller_id']):
            fail('unavailable')
        return {'url': '/watches/' + row['listing_id']}

    async def check_due(self, limit=20):
        """One bounded pass over the follows with notices that were looked at longest ago."""
        async with self.pool.acquire() as conn:
            due = await conn.fetch('SELECT actor_id,seller_id FROM l22_follows WHERE following AND alerts '
                                   'ORDER BY checked_at LIMIT $1', limit)
        listed, raised = {}, 0
        for item in due:
            actor, seller = item['actor_id'], item['seller_id']
            if seller not in listed:
                listed[seller] = await self.facts.search(seller_id=str(seller), sort='newest', limit=24)
            async with self.work(actor) as conn:
                # Only a follow that still wants notices receives them, from the start of its current period.
                row = await conn.fetchrow('SELECT * FROM l22_follows WHERE actor_id=$1 AND seller_id=$2 '
                                          'AND following AND alerts FOR UPDATE', actor, seller)
                if row is None:
                    continue
                name = decoded(row['facts']).get('name')
                for listing in listed[seller] or ():
                    published, revision = instant(listing.get('published_at')), listing.get('revision')
                    if not published or published <= row['since'] or type(revision) is not int:
                        continue
                    # The publication time names the publication; a later edit raises the revision but not this.
                    key = f"seller-follows:{actor}:{seller}:{listing['id']}:{published.isoformat()}"
                    inserted = await conn.fetchval(
                        'INSERT INTO l22_follow_notices(id,actor_id,seller_id,listing_id,publication_revision,detail,'
                        'sample,occurred_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) '
                        'ON CONFLICT DO NOTHING RETURNING id', uuid5(NAMESPACE_URL, key), actor, seller,
                        listing['id'], revision, json.dumps({'title': listing.get('title'), 'seller_name': name}),
                        listing.get('demo') is True, published)
                    raised += inserted is not None
                await conn.execute('UPDATE l22_follows SET checked_at=clock_timestamp() '
                                   'WHERE actor_id=$1 AND seller_id=$2', actor, seller)
        return raised
