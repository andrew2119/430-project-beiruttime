"""Durable saved watches and their chosen alerts, kept in the service database."""
import asyncio
import hashlib
import json
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from uuid import UUID, uuid4

from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.listing_facts import ABSENT

from .routes import MESSAGES

VERSION = 'communications.saved-watches.v1'
KINDS = ('price', 'bid', 'ending', 'sold')
ENDING_WINDOW = timedelta(minutes=30)
SAVED_LIMIT = 200
STATUSES = {'denied': 403, 'stale': 409, 'conflict': 409, 'invalid': 422, 'unavailable': 503}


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


def minor(money):
    """Integer minor units of a public US dollar amount, or None."""
    if not isinstance(money, dict) or money.get('currency') != 'USD':
        return None
    try:
        value = Decimal(str(money.get('amount'))) * 100
    except InvalidOperation:
        return None
    return int(value) if value.is_finite() and value == value.to_integral_value() and value >= 0 else None


async def observe(facts, listing_id, bids=False):
    """What anyone may know about a listing now. A field that could not be read is left out."""
    detail, sale = await asyncio.gather(facts.watch(listing_id), facts.sale(listing_id))
    seen = {}
    if isinstance(sale, dict) and type(sale.get('sold')) is bool:
        seen['sold'] = sale['sold']
    if isinstance(detail, dict) and isinstance(detail.get('title'), str):
        thumbnail, seller = detail.get('thumbnail'), detail.get('seller')
        seen.update(
            title=detail['title'], price_minor=minor(detail.get('price')), sale_mode=detail.get('sale_mode'),
            sale_state=detail.get('sale_state'), ends_at=detail.get('ends_at'), revision=detail.get('revision'),
            demo=detail.get('demo') is True,
            image={key: thumbnail.get(key) for key in ('url', 'alt', 'alt_ar')} if isinstance(thumbnail, dict) else None,
            seller=seller.get('display_name') if isinstance(seller, dict) else None)
        if detail.get('sale_state') == 'sold':
            seen['sold'] = True
    if seen.get('sold'):
        seen['status'] = 'sold'
    elif detail is ABSENT:
        seen['status'] = 'unavailable'
    elif 'title' in seen:
        seen['status'] = 'available' if seen['sale_state'] == 'available' else 'unavailable'
    if bids and seen.get('sale_mode') == 'auction':
        snapshot = await facts.auction(listing_id)
        if snapshot and isinstance(snapshot.get('bids'), list):
            # Only a published bid counts: a private maximum raise moves the auction's own sequence without one.
            published = [bid for bid in snapshot['bids'] if isinstance(bid, dict) and type(bid.get('sequence')) is int]
            latest = max(published, key=lambda bid: bid['sequence'], default={})
            seen.update(bid_sequence=latest.get('sequence', 0), bid_minor=minor(latest.get('amount')),
                        ends_at=snapshot.get('ends_at') or seen.get('ends_at'))
    return seen


def occurrences(alerts, baseline, now_seen, now):
    """The alerts that are newly true, and the baseline to compare against next time."""
    baseline, found = dict(baseline), []
    price = now_seen.get('price_minor')
    if 'price' in alerts and price is not None:
        before = baseline.get('price')
        if before is not None and before != price:
            found.append(('price', f"price:{now_seen.get('revision')}:{price}", {'from_minor': before, 'to_minor': price}))
        baseline['price'] = price
    sequence = now_seen.get('bid_sequence')
    if 'bid' in alerts and sequence is not None:
        before = baseline.get('bid')
        if before is not None and sequence > before:
            found.append(('bid', f'bid:{sequence}', {'to_minor': now_seen.get('bid_minor')}))
        baseline['bid'] = sequence if before is None else max(before, sequence)
    if 'sold' in alerts and 'sold' in now_seen:
        if now_seen['sold'] and baseline.get('sold') is False:
            found.append(('sold', 'sold', {}))
        baseline['sold'] = now_seen['sold']
    ends = instant(now_seen.get('ends_at'))
    if ('ending' in alerts and ends and not now_seen.get('sold') and now_seen.get('status') != 'unavailable'
            and timedelta(0) < ends - now <= ENDING_WINDOW):
        found.append(('ending', 'ending:' + ends.astimezone(timezone.utc).isoformat(), {'ends_at': now_seen['ends_at']}))
    return found, baseline


def card(row, now_seen):
    """The current public card of a saved watch. The last known title and a confirmed sale stay when they cannot be
    re-read; a seller is named only from a listing read now."""
    known = {**decoded(row['facts']), **now_seen}
    unread_sale = 'sold' not in now_seen and known.get('sold') is True
    status = 'sold' if unread_sale else now_seen.get('status') or 'unavailable'
    return {'watch_id': row['listing_id'], 'revision': row['revision'], 'saved': True, 'alerts': list(row['alerts']),
            'status': status, 'title': known.get('title'), 'price_minor': known.get('price_minor'), 'currency': 'USD',
            'sale_mode': known.get('sale_mode'), 'sale_state': known.get('sale_state'), 'ends_at': known.get('ends_at'),
            'image': known.get('image'), 'seller': now_seen.get('seller'), 'demo': known.get('demo') is True,
            'current': 'status' in now_seen and not unread_sale}


class SavedWatches:
    def __init__(self, pool, facts):
        self.pool = pool
        self.facts = facts

    def work(self, owner):
        return unit_of_work(self.pool, lock_key='saved-watches:' + str(owner))

    @staticmethod
    def digest(subject, command):
        return hashlib.sha256(json.dumps([subject, command], sort_keys=True).encode()).hexdigest()

    @staticmethod
    async def prior(conn, owner, operation, hashed):
        row = await conn.fetchrow('SELECT request_hash,result FROM l22_saved_watch_operations '
                                  'WHERE owner_id=$1 AND operation_id=$2', owner, operation)
        if row is None:
            return None
        if row['request_hash'] != hashed:
            fail('conflict')
        return decoded(row['result'])

    @staticmethod
    async def retain(conn, owner, operation, hashed, result):
        await conn.execute('INSERT INTO l22_saved_watch_operations(owner_id,operation_id,request_hash,result) '
                           'VALUES($1,$2,$3,$4::jsonb)', owner, operation, hashed, json.dumps(result))

    async def lookup(self, owner, operation):
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow('SELECT result FROM l22_saved_watch_operations '
                                      'WHERE owner_id=$1 AND operation_id=$2', owner, operation)
        return decoded(row['result']) if row else None

    async def save(self, owner, listing_id, command):
        alerts = [kind for kind in KINDS if kind in command['alerts']]
        if len(alerts) != len(command['alerts']):
            fail('invalid')
        operation, hashed = command['operation_id'], self.digest(listing_id, command)
        async with self.pool.acquire() as conn:
            retained = await self.prior(conn, owner, operation, hashed)
        if retained:
            return retained
        # Read before taking the lock: no other service is called inside the transaction.
        now_seen = await observe(self.facts, listing_id, 'bid' in alerts) if command['saved'] else {}
        async with self.work(owner) as conn:
            retained = await self.prior(conn, owner, operation, hashed)
            if retained:
                return retained
            row = await conn.fetchrow('SELECT * FROM l22_saved_watches WHERE owner_id=$1 AND listing_id=$2 FOR UPDATE',
                                      owner, listing_id)
            revision = row['revision'] if row else 0
            if command['expected_revision'] != revision:
                fail('stale')
            was_saved = bool(row and row['saved'])
            enabled = alerts if command['saved'] else []
            added = [kind for kind in enabled if not (was_saved and kind in row['alerts'])]
            newly = command['saved'] and not was_saved
            if newly:
                if now_seen.get('status') != 'available':
                    fail('unavailable')
                count = await conn.fetchval('SELECT count(*) FROM l22_saved_watches WHERE owner_id=$1 AND saved', owner)
                if count >= SAVED_LIMIT:
                    fail('invalid')
            if added and 'status' not in now_seen:
                fail('unavailable')
            since = decoded(row['alert_since']) if was_saved else {}
            baseline = decoded(row['seen']) if was_saved else {}
            since = {kind: value for kind, value in since.items() if kind in enabled}
            baseline = {kind: value for kind, value in baseline.items() if kind in enabled}
            for kind in added:
                since[kind] = {'since_revision': revision + 1, 'source_revision': now_seen.get('revision')}
                start = {'price': now_seen.get('price_minor'), 'bid': now_seen.get('bid_sequence'),
                         'sold': now_seen.get('sold')}.get(kind)
                if start is not None:
                    baseline[kind] = start
            facts = {**(decoded(row['facts']) if row else {}), **now_seen}
            await conn.execute(
                'INSERT INTO l22_saved_watches(owner_id,listing_id,revision,saved,alerts,alert_since,facts,seen,'
                'saved_at,checked_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,now(),now()) '
                'ON CONFLICT(owner_id,listing_id) DO UPDATE SET revision=$3,saved=$4,alerts=$5,alert_since=$6::jsonb,'
                'facts=$7::jsonb,seen=$8::jsonb,checked_at=now(),'
                'saved_at=CASE WHEN $9 THEN now() ELSE l22_saved_watches.saved_at END',
                owner, listing_id, revision + 1, command['saved'], enabled, json.dumps(since), json.dumps(facts),
                json.dumps(baseline), newly)
            result = {'schema_version': VERSION, 'operation_id': operation, 'subject_id': str(owner),
                      'watch_id': listing_id, 'actor_id': str(owner), 'organization_id': None,
                      'expected_revision': revision,
                      'source_revision': now_seen.get('revision') if newly else None,
                      'state': 'saved' if command['saved'] else 'removed', 'revision': revision + 1,
                      'pending_reason': None, 'next_actor': None, 'next_review_at': None}
            await self.retain(conn, owner, operation, hashed, result)
        return result

    async def record(self, owner, listing_id):
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow('SELECT * FROM l22_saved_watches WHERE owner_id=$1 AND listing_id=$2',
                                      owner, listing_id)
        since = decoded(row['alert_since']) if row and row['saved'] else {}
        return {'watch_id': listing_id, 'alert_subscriptions': since,
                'ending_since_revision': since.get('ending', {}).get('since_revision'),
                'revision': row['revision'] if row else 0, 'saved': bool(row and row['saved']),
                'alerts': list(row['alerts']) if row and row['saved'] else []}

    async def listing(self, owner, offset, limit):
        async with self.pool.acquire() as conn:
            async with conn.transaction(isolation='repeatable_read', readonly=True):
                total = await conn.fetchval('SELECT count(*) FROM l22_saved_watches WHERE owner_id=$1 AND saved', owner)
                rows = await conn.fetch(
                    'SELECT * FROM l22_saved_watches WHERE owner_id=$1 AND saved '
                    'ORDER BY saved_at DESC,listing_id OFFSET $2 LIMIT $3', owner, offset, limit)
        current = [{} for _ in rows]

        async def refresh(index, listing_id):
            current[index] = await observe(self.facts, listing_id)

        # One overall deadline: a slow neighbour leaves the remaining cards marked as not current.
        tasks = [asyncio.create_task(refresh(index, row['listing_id'])) for index, row in enumerate(rows)]
        if tasks:
            done, waiting = await asyncio.wait(tasks, timeout=2.5)
            for task in waiting:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        # A sale confirmed here is kept, so a watch without alerts still shows it when it cannot be re-read.
        changed = [(owner, row['listing_id'], json.dumps({'sold': now_seen['sold']}))
                   for row, now_seen in zip(rows, current)
                   if 'sold' in now_seen and decoded(row['facts']).get('sold') is not now_seen['sold']]
        if changed:
            async with self.pool.acquire() as conn:
                await conn.executemany('UPDATE l22_saved_watches SET facts=facts||$3::jsonb '
                                       'WHERE owner_id=$1 AND listing_id=$2', changed)
        return {'items': [card(row, now_seen) for row, now_seen in zip(rows, current)],
                'total': total, 'offset': offset, 'limit': limit}

    async def alerts(self, owner, offset, limit):
        async with self.pool.acquire() as conn:
            async with conn.transaction(isolation='repeatable_read', readonly=True):
                counts = await conn.fetchrow(
                    'SELECT count(*) AS total, count(*) FILTER (WHERE read_at IS NULL) AS unread '
                    'FROM l22_saved_watch_alerts WHERE owner_id=$1 AND cleared_at IS NULL', owner)
                rows = await conn.fetch(
                    'SELECT a.*, w.facts FROM l22_saved_watch_alerts a LEFT JOIN l22_saved_watches w '
                    'ON w.owner_id=a.owner_id AND w.listing_id=a.listing_id WHERE a.owner_id=$1 AND a.cleared_at IS NULL '
                    'ORDER BY a.event_time DESC,a.id DESC OFFSET $2 LIMIT $3', owner, offset, limit)
        items = [{'id': str(row['id']), 'watch_id': row['listing_id'], 'kind': row['kind'],
                  'title': (decoded(row['facts']) or {}).get('title'), 'detail': decoded(row['detail']),
                  'sample': row['sample'], 'event_time': row['event_time'].isoformat(),
                  'read': row['read_at'] is not None, 'revision': row['revision']} for row in rows]
        return {'items': items, 'total': counts['total'], 'unread': counts['unread'], 'offset': offset, 'limit': limit}

    async def mark(self, owner, alert_id: UUID, command):
        operation, hashed = command['operation_id'], self.digest(str(alert_id), command)
        async with self.work(owner) as conn:
            retained = await self.prior(conn, owner, operation, hashed)
            if retained:
                return retained
            row = await conn.fetchrow('SELECT revision,cleared_at FROM l22_saved_watch_alerts '
                                      'WHERE id=$1 AND owner_id=$2 FOR UPDATE', alert_id, owner)
            if row is None or row['cleared_at'] is not None:
                raise PublicError('not_found', MESSAGES['stale'], status=404)
            if row['revision'] != command['expected_revision']:
                fail('stale')
            column = 'read_at' if command['action'] == 'read' else 'cleared_at'
            await conn.execute(f'UPDATE l22_saved_watch_alerts SET {column}=COALESCE({column},now()),'
                               'revision=revision+1 WHERE id=$1 AND owner_id=$2', alert_id, owner)
            result = {'schema_version': VERSION, 'operation_id': operation, 'alert_id': str(alert_id),
                      'state': 'read' if command['action'] == 'read' else 'cleared', 'revision': row['revision'] + 1}
            await self.retain(conn, owner, operation, hashed, result)
        return result

    async def check_due(self, limit=20):
        """One bounded pass over the watches with alerts that were looked at longest ago."""
        async with self.pool.acquire() as conn:
            due = await conn.fetch(
                'SELECT owner_id,listing_id,alerts,revision FROM l22_saved_watches WHERE saved AND cardinality(alerts)>0 '
                'ORDER BY checked_at LIMIT $1', limit)
        raised = 0
        for item in due:
            now_seen = await observe(self.facts, item['listing_id'], bool({'bid', 'ending'} & set(item['alerts'])))
            async with self.work(item['owner_id']) as conn:
                # A choice saved during the read set a newer starting point; the older read is dropped.
                row = await conn.fetchrow('SELECT * FROM l22_saved_watches WHERE owner_id=$1 AND listing_id=$2 '
                                          'AND saved FOR UPDATE', item['owner_id'], item['listing_id'])
                if row is None or row['revision'] != item['revision']:
                    continue
                now = await conn.fetchval('SELECT clock_timestamp()')
                found, baseline = occurrences(row['alerts'], decoded(row['seen']), now_seen, now)
                for kind, occurrence, detail in found:
                    inserted = await conn.fetchval(
                        'INSERT INTO l22_saved_watch_alerts(id,owner_id,listing_id,kind,occurrence,detail,sample,'
                        'event_time) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) '
                        'ON CONFLICT(owner_id,listing_id,kind,occurrence) DO NOTHING RETURNING id',
                        uuid4(), row['owner_id'], row['listing_id'], kind, occurrence, json.dumps(detail),
                        bool(now_seen.get('demo', decoded(row['facts']).get('demo'))), now)
                    raised += inserted is not None
                await conn.execute(
                    'UPDATE l22_saved_watches SET facts=$3::jsonb,seen=$4::jsonb,checked_at=clock_timestamp() '
                    'WHERE owner_id=$1 AND listing_id=$2', row['owner_id'], row['listing_id'],
                    json.dumps({**decoded(row['facts']), **now_seen}), json.dumps(baseline))
        return raised
