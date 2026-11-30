"""Live PostgreSQL storage and source access for private messages (census F40).

`LiveStore` keeps the rules of the single-file `domain.Store` (membership intervals, blocks,
receipts bound to the original organization, contact masking before payment) on the service
database, and adds protected watch photos inside a conversation. It publishes no events.
`SourceAccess` is the authenticated `messages_authority`: listing conversations are fixed at
opening to the asking buyer and the listing's seller; order conversations follow the current
order, read with the member's own sign-in, so only the order's buyer and seller ever pass.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import re
import warnings
from datetime import timezone
from uuid import UUID, uuid4

from bt_bulkheads import Unavailable
from bt_runtime.app.db import unit_of_work
from .domain import CONTACT, VERSION, Denied, bounded, instant, integer, storable

KEYS = ('id', 'kind', 'subject_id', 'watch_id', 'organization_id', 'source_revision', 'quote_revision',
        'policy_revision', 'original_work_id', 'active_support', 'paid_held')
# Every member of a conversation sees its whole history; a fixed opening instant keeps snapshots stable.
OPENED = '2000-01-01T00:00:00+00:00'
PHOTO_BYTES = 5 * 1024 * 1024
PHOTO_PIXELS = 12_000_000
# The largest message number the database column holds.
LAST = 2**31 - 1
# An order in one of these states is an active sale: neither side may block the other until it ends.
# A fenced expiry still has an unresolved payment on a held watch, so its support conversation stays.
ACTIVE = ('awaiting_notification', 'awaiting_payment', 'payment_unknown', 'expired_fenced', 'paid_held')
IDENTIFIER = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')


def iso(value):
    return value.astimezone(timezone.utc).isoformat() if value is not None else None


def parsed(value):
    # jsonb arrives as text unless the pool registers a codec.
    return value if isinstance(value, (dict, list)) else json.loads(value)


def organization_key(organization):
    return json.dumps(organization)


def scrub(raw):
    """Re-encode a photo so no location, camera or other hidden data leaves the sender's device."""
    if not isinstance(raw, (bytes, bytearray)) or not 0 < len(raw) <= PHOTO_BYTES:
        raise Denied('unsafe_photo', 422)
    try:
        from PIL import Image, ImageOps, UnidentifiedImageError
    except ImportError:
        raise Denied('source_unavailable', 503) from None
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(bytes(raw))) as source:
                if source.format not in ('JPEG', 'PNG', 'WEBP') or getattr(source, 'n_frames', 1) != 1:
                    raise Denied('unsafe_photo', 422)
                if source.width * source.height > PHOTO_PIXELS:
                    raise Denied('unsafe_photo', 422)
                source.load()
                oriented = ImageOps.exif_transpose(source).convert('RGB')
                clean = Image.new('RGB', oriented.size)
                clean.paste(oriented)
                output = io.BytesIO()
                clean.save(output, format='JPEG', quality=85)
                result = output.getvalue()
                if len(result) > PHOTO_BYTES:
                    raise Denied('unsafe_photo', 422)
                return result, clean.width, clean.height
    except Denied:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise Denied('unsafe_photo', 422) from None


def validate(snapshot):
    data = {key: snapshot[key] for key in KEYS}
    if data['kind'] not in ('listing', 'order', 'business'):
        raise Denied('invalid_request', 422)
    for key in ('id', 'subject_id', 'watch_id'):
        bounded(data[key])
    integer(data['source_revision'], 1)
    integer(data['policy_revision'], 1)
    if data['quote_revision'] is not None:
        integer(data['quote_revision'], 1)
    if type(data['active_support']) is not bool or type(data['paid_held']) is not bool:
        raise Denied('invalid_request', 422)
    members = snapshot['members']
    if not 1 <= len(members) <= 50:
        raise Denied('invalid_request', 422)
    shaped = []
    for member in members:
        bounded(member['actor_id'])
        start = instant(member['joined_at'])
        end = instant(member['left_at']) if member['left_at'] is not None else None
        if end is not None and end <= start:
            raise Denied('invalid_request', 422)
        shaped.append({'actor': member['actor_id'], 'joined': start.isoformat(),
                       'left_at': end.isoformat() if end else None, 'organization': member.get('organization_id')})
    return data, sorted(shaped, key=lambda m: (m['actor'], m['joined']))


class LiveStore:
    """One service-owned transaction per call; commands on one conversation are serialized."""

    def __init__(self, pool):
        self.pool = pool

    def tx(self, thread=None):
        return unit_of_work(self.pool, lock_key=None if thread is None else 'l22.messages:' + thread)

    async def provision(self, snapshot, context=None):
        data, members = validate(snapshot)
        async with self.tx(data['id']) as db:
            stored = await db.fetchrow('SELECT data,context FROM l22_threads WHERE id=$1', data['id'])
            previous = parsed(stored['data']) if stored else None
            if stored and context and parsed(stored['context']) != context:
                await db.execute('UPDATE l22_threads SET context=$2::jsonb WHERE id=$1', data['id'], json.dumps(context))
            if previous and data['source_revision'] < previous['source_revision']:
                raise Denied('source_revision', 409)
            if previous and any(data[key] != previous[key] for key in ('kind', 'subject_id', 'watch_id', 'organization_id', 'original_work_id')):
                raise Denied('scope')
            data['revision'] = previous['revision'] if previous else 1
            current = [{'actor': r['actor'], 'joined': iso(r['joined']), 'left_at': iso(r['left_at']), 'organization': r['organization']}
                       for r in await db.fetch('SELECT actor,joined,left_at,organization FROM l22_members WHERE thread=$1 ORDER BY actor,joined', data['id'])]
            if previous and data == previous and current == members:
                return data
            if previous:
                data['revision'] += 1
            await db.execute('''INSERT INTO l22_threads(id,data,context) VALUES($1,$2::jsonb,$3::jsonb)
                ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=now()''', data['id'], json.dumps(data), json.dumps(context or {}))
            await db.execute('DELETE FROM l22_members WHERE thread=$1', data['id'])
            for member in members:
                await db.execute('INSERT INTO l22_members VALUES($1,$2,$3,$4,$5)', data['id'], member['actor'],
                                 instant(member['joined']), instant(member['left_at']) if member['left_at'] else None, member['organization'])
        return data

    async def thread(self, thread_id):
        async with self.tx() as db:
            row = await db.fetchrow('SELECT data,context FROM l22_threads WHERE id=$1', thread_id)
            if row is None:
                return None
            members = await db.fetch('SELECT actor,joined,left_at,organization FROM l22_members WHERE thread=$1 ORDER BY actor,joined', thread_id)
            return parsed(row['data']), parsed(row['context']), [{'actor_id': m['actor'], 'joined_at': iso(m['joined']), 'left_at': iso(m['left_at']),
                                      'organization_id': m['organization']} for m in members]

    async def mine(self, actor, organization, cursor, limit):
        """The conversations this person currently belongs to in this scope, most recent activity first."""
        async with self.tx() as db:
            where = '''FROM l22_threads t WHERE EXISTS (SELECT 1 FROM l22_members m WHERE m.thread=t.id AND m.actor=$1
                AND m.organization IS NOT DISTINCT FROM $2 AND m.joined<=now() AND (m.left_at IS NULL OR now()<m.left_at))'''
            total = await db.fetchval('SELECT count(*) ' + where, actor, organization)
            rows = await db.fetch('''SELECT t.id AS thread, coalesce((SELECT max(sent) FROM l22_messages x WHERE x.thread=t.id), t.updated_at) AS active
                ''' + where + ' ORDER BY active DESC, t.id LIMIT $3 OFFSET $4', actor, organization, limit, cursor)
            return [r['thread'] for r in rows], total

    async def _access(self, db, thread_id, actor, organization, facts, now):
        row = await db.fetchval('SELECT data FROM l22_threads WHERE id=$1', thread_id)
        if row is None:
            raise Denied('membership')
        thread = parsed(row)
        if not isinstance(facts, dict):
            raise Denied('source_unavailable', 503)
        if not facts or facts.get('state') != 'authorized':
            unavailable = not facts or facts.get('state') == 'unavailable'
            raise Denied('source_unavailable' if unavailable else 'scope', 503 if unavailable else 403)
        bindings = {'actor_id': actor, 'organization_id': organization, 'thread_id': thread_id,
                    'subject_id': thread['subject_id'], 'watch_id': thread['watch_id']}
        if any(facts.get(key) != value for key, value in bindings.items()) or facts.get('subject_organization_id') != thread['organization_id']:
            raise Denied('scope')
        if any(facts.get(key) != thread[key] for key in ('source_revision', 'quote_revision', 'policy_revision', 'paid_held', 'active_support')):
            raise Denied('source_revision', 409)
        members = await db.fetch('SELECT * FROM l22_members WHERE thread=$1 AND actor=$2', thread_id, actor)
        current = [m for m in members if m['joined'] <= now and (m['left_at'] is None or now < m['left_at'])]
        if len(current) != 1 or facts.get('current_member') is not True or current[0]['organization'] != organization:
            raise Denied('membership')
        return thread, current[0]

    async def _blocks(self, db, thread_id):
        return await db.fetch('SELECT actor,target FROM l22_blocks WHERE thread=$1', thread_id)

    @staticmethod
    def _blocked(thread, actor, blocks):
        return not thread['active_support'] and any(actor in (b['actor'], b['target']) for b in blocks)

    async def read(self, thread_id, actor, organization, facts, now, cursor=0, limit=20):
        integer(cursor, 0, LAST)
        integer(limit, 1, 50)
        async with self.tx() as db:
            thread, member = await self._access(db, thread_id, actor, organization, facts, now)
            blocks = await self._blocks(db, thread_id)
            if self._blocked(thread, actor, blocks):
                raise Denied('blocked')
            start = member['joined']
            total = await db.fetchval('SELECT count(*) FROM l22_messages WHERE thread=$1 AND sent>=$2', thread_id, start)
            marker = await db.fetchval('SELECT sequence FROM l22_markers WHERE thread=$1 AND actor=$2', thread_id, actor)
            unread = await db.fetchval('SELECT count(*) FROM l22_messages WHERE thread=$1 AND sent>=$2 AND actor<>$3 AND sequence>$4',
                                       thread_id, start, actor, marker or 0)
            rows = await db.fetch('''SELECT m.*, p.width, p.height FROM l22_messages m LEFT JOIN l22_photos p ON p.id=m.photo
                WHERE m.thread=$1 AND m.sent>=$2 AND m.sequence>$3 ORDER BY m.sequence LIMIT $4''', thread_id, start, cursor, limit + 1)
            page = rows[:limit]
            items = []
            for r in page:
                mine = r['actor'] == actor
                masked = CONTACT.sub('•••', r['body']) if not thread['paid_held'] else r['body']
                hidden = not thread['paid_held'] and bool(CONTACT.search(r['body']))
                # Before payment is held only the sender ever receives their own unmasked words.
                items.append({'sequence': r['sequence'], 'actor_id': r['actor'], 'mine': mine,
                              'body': r['body'] if mine or thread['paid_held'] else masked,
                              'sent_at': iso(r['sent']), 'preview': masked if not thread['paid_held'] else '',
                              'correction_required': hidden,
                              'photo': {'id': str(r['photo']), 'width': r['width'], 'height': r['height']} if r['photo'] else None})
            return {'thread': thread, 'items': items, 'total': total,
                    'next_cursor': page[-1]['sequence'] if page and len(rows) > limit else None,
                    'unread': unread, 'blocked': [b['target'] for b in blocks if b['actor'] == actor]}

    async def lookup(self, thread_id, actor, organization, facts, now, operation):
        bounded(operation)
        async with self.tx() as db:
            thread, _ = await self._access(db, thread_id, actor, organization, facts, now)
            row = await db.fetchrow('SELECT result,organization,kind FROM l22_receipts WHERE thread=$1 AND actor=$2 AND operation=$3', thread_id, actor, operation)
            if self._blocked(thread, actor, await self._blocks(db, thread_id)) and (not row or row['kind'] != 'block'):
                raise Denied('blocked')
            if row and row['organization'] != organization_key(organization):
                raise Denied('operation_conflict', 409)
            return parsed(row['result']) if row else {'schema_version': VERSION, 'operation_id': operation, 'state': 'pending', 'pending_reason': 'not_recorded'}

    async def command(self, thread_id, actor, organization, facts, now, body, photo=None):
        if not isinstance(body, dict) or set(body) - {'operation_id', 'expected_revision', 'source_revision', 'quote_revision', 'policy_revision', 'kind', 'body', 'target', 'sequence'}:
            raise Denied('invalid_request', 422)
        operation = bounded(body.get('operation_id'))
        kind = body.get('kind')
        if kind not in ('send', 'read', 'block', 'unblock', 'report', 'appeal', 'delivery') or (photo is not None and kind != 'send'):
            raise Denied('invalid_request', 422)
        integer(body.get('expected_revision'), 1)
        integer(body.get('source_revision'), 1)
        integer(body.get('policy_revision'), 1)
        if 'quote_revision' not in body:
            raise Denied('invalid_request', 422)
        if body['quote_revision'] is not None:
            integer(body['quote_revision'], 1)
        fingerprint = {**body, 'photo': hashlib.sha256(photo[0]).hexdigest() if photo else None}
        digest = hashlib.sha256(json.dumps(fingerprint, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        async with self.tx(thread_id) as db:
            thread, member = await self._access(db, thread_id, actor, organization, facts, now)
            blocks = await self._blocks(db, thread_id)
            prior = await db.fetchrow('SELECT * FROM l22_receipts WHERE thread=$1 AND actor=$2 AND operation=$3', thread_id, actor, operation)
            block_retry = prior is not None and prior['kind'] == kind == 'block'
            if kind not in ('unblock', 'report', 'appeal') and not block_retry and self._blocked(thread, actor, blocks):
                raise Denied('blocked')
            if prior:
                if prior['organization'] != organization_key(organization) or prior['digest'] != digest:
                    raise Denied('operation_conflict', 409)
                return parsed(prior['result'])
            if any(body.get(k) != thread[k] for k in ('source_revision', 'quote_revision', 'policy_revision')) or body['expected_revision'] != thread['revision']:
                raise Denied('revision', 409)
            sequence = None
            if kind == 'send':
                if photo is None:
                    text = bounded(body.get('body'), 4000)
                else:
                    # A photo may go alone or with a short caption.
                    text = body.get('body') or ''
                    if not isinstance(text, str) or len(text) > 4000 or not storable(text):
                        raise Denied('invalid_request', 422)
                photo_id = None
                if photo is not None:
                    photo_id = uuid4()
                    await db.execute('INSERT INTO l22_photos(id,thread,actor,bytes,width,height) VALUES($1,$2,$3,$4,$5,$6)',
                                     photo_id, thread_id, actor, photo[0], photo[1], photo[2])
                sequence = await db.fetchval('SELECT coalesce(max(sequence),0)+1 FROM l22_messages WHERE thread=$1', thread_id)
                await db.execute('INSERT INTO l22_messages(thread,sequence,actor,body,photo,sent) VALUES($1,$2,$3,$4,$5,$6)',
                                 thread_id, sequence, actor, text, photo_id, now)
            elif kind == 'read':
                sequence = integer(body.get('sequence'), 0, LAST)
                sent = await db.fetchval('SELECT sent FROM l22_messages WHERE thread=$1 AND sequence=$2', thread_id, sequence)
                if sequence and (sent is None or sent < member['joined']):
                    raise Denied('membership')
                await db.execute('''INSERT INTO l22_markers VALUES($1,$2,$3)
                    ON CONFLICT(thread,actor) DO UPDATE SET sequence=greatest(l22_markers.sequence, excluded.sequence)''', thread_id, actor, sequence)
            elif kind in ('block', 'unblock'):
                target = bounded(body.get('target'))
                if target == actor or not await db.fetchval('SELECT 1 FROM l22_members WHERE thread=$1 AND actor=$2', thread_id, target):
                    raise Denied('membership')
                if kind == 'block':
                    # No ordinary block may sever an active sale or support obligation.
                    if thread['active_support']:
                        raise Denied('support_required', 409)
                    await db.execute('INSERT INTO l22_blocks VALUES($1,$2,$3) ON CONFLICT DO NOTHING', thread_id, actor, target)
                else:
                    await db.execute('DELETE FROM l22_blocks WHERE thread=$1 AND actor=$2 AND target=$3', thread_id, actor, target)
            elif kind in ('report', 'appeal'):
                sequence = integer(body.get('sequence'), 1, LAST)
                sent = await db.fetchval('SELECT sent FROM l22_messages WHERE thread=$1 AND sequence=$2', thread_id, sequence)
                if sent is None or sent < member['joined']:
                    raise Denied('membership')
                reason = bounded(body.get('body'), 1000)
                await db.execute('INSERT INTO l22_reports(thread,actor,sequence,kind,reason) VALUES($1,$2,$3,$4,$5)', thread_id, actor, sequence, kind, reason)
            elif kind == 'delivery':
                if not thread['paid_held']:
                    raise Denied('payment_required')
                await db.execute('''INSERT INTO l22_delivery VALUES($1,$2,$3,$4)
                    ON CONFLICT(thread,actor) DO UPDATE SET value=excluded.value, saved=excluded.saved''',
                                 thread_id, actor, bounded(body.get('body'), 500), now)
            thread['revision'] += 1
            result = {'schema_version': VERSION, 'operation_id': operation, 'state': 'accepted', 'revision': thread['revision']}
            if sequence is not None:
                result['sequence'] = sequence
            await db.execute('UPDATE l22_threads SET data=$2::jsonb, updated_at=now() WHERE id=$1', thread_id, json.dumps(thread))
            await db.execute('INSERT INTO l22_receipts(thread,actor,operation,digest,result,organization,kind) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)',
                             thread_id, actor, operation, digest, json.dumps(result), organization_key(organization), kind)
            return result

    async def photo(self, thread_id, actor, organization, facts, now, photo_id):
        try:
            identifier = UUID(photo_id)
        except (ValueError, TypeError, AttributeError):
            raise Denied('membership') from None
        async with self.tx() as db:
            thread, member = await self._access(db, thread_id, actor, organization, facts, now)
            if self._blocked(thread, actor, await self._blocks(db, thread_id)):
                raise Denied('blocked')
            # A photo is visible exactly like the message that carries it.
            row = await db.fetchrow('''SELECT p.bytes FROM l22_messages m JOIN l22_photos p ON p.id=m.photo
                WHERE m.thread=$1 AND m.photo=$2 AND m.sent>=$3''', thread_id, identifier, member['joined'])
            if row is None:
                raise Denied('membership')
            return bytes(row['bytes'])

    async def delivery(self, thread_id, actor, organization, facts, now):
        async with self.tx() as db:
            thread, member = await self._access(db, thread_id, actor, organization, facts, now)
            if self._blocked(thread, actor, await self._blocks(db, thread_id)):
                raise Denied('blocked')
            if not thread['paid_held']:
                raise Denied('payment_required')
            rows = await db.fetch('SELECT actor,value,saved FROM l22_delivery WHERE thread=$1 AND saved>=$2', thread_id, member['joined'])
            visible = []
            for row in rows:
                intervals = await db.fetch('SELECT joined,left_at FROM l22_members WHERE thread=$1 AND actor=$2', thread_id, row['actor'])
                if any(m['joined'] <= row['saved'] and m['joined'] <= now and (m['left_at'] is None or now < m['left_at']) for m in intervals):
                    visible.append({'actor': row['actor'], 'value': row['value'], 'mine': row['actor'] == actor})
            return {'items': visible}

    async def status(self, thread_id, actor, organization, facts, now):
        async with self.tx() as db:
            thread, _ = await self._access(db, thread_id, actor, organization, facts, now)
            # The other side comes from membership, so it is known before they have written anything.
            others = await db.fetch('SELECT DISTINCT actor FROM l22_members WHERE thread=$1 AND actor<>$2 AND joined<=$3 AND (left_at IS NULL OR $3<left_at)',
                                    thread_id, actor, now)
            return {'thread': thread, 'blocked': [b['target'] for b in await self._blocks(db, thread_id) if b['actor'] == actor],
                    'counterpart': others[0]['actor'] if len(others) == 1 else None}


async def answer(client, path, headers=None):
    """One bounded source read: the JSON body, None when the record is absent or not yours, or 503."""
    try:
        result = await client.request('GET', path, headers=headers or {})
    except Exception:
        raise Denied('source_unavailable', 503) from None
    if isinstance(result, Unavailable):
        raise Denied('source_unavailable', 503)
    if result.status_code in (401, 403, 404):
        return None
    if result.status_code != 200:
        raise Denied('source_unavailable', 503)
    try:
        return result.json()
    except ValueError:
        raise Denied('source_unavailable', 503) from None


class SourceAccess:
    """Per-request authority. Each answer is current for this sign-in only and never cached."""

    def __init__(self, store, catalog, orders, token, request_id):
        self.store, self.catalog, self.orders = store, catalog, orders
        self.headers = {'Authorization': 'Bearer ' + token, 'X-Request-ID': request_id}

    async def _watch(self, listing):
        if not IDENTIFIER.match(listing):
            return None
        return await answer(self.catalog, '/v1/discovery/watches/' + listing)

    async def _order(self, order):
        if not IDENTIFIER.match(order):
            return None
        found = await answer(self.orders, '/v1/orders/' + order, self.headers)
        return found.get('order') if isinstance(found, dict) else None

    async def _listing_snapshot(self, listing, buyer):
        # The owner comes from the authenticated listing record, the labels from the public page.
        owner = await answer(self.catalog, '/v1/listings/' + listing + '/report-subject', self.headers)
        if owner is None:
            raise Denied('not_found', 404)
        seller, organization = owner.get('seller_id'), owner.get('organization_id')
        if owner.get('id') != listing or not isinstance(seller, str) or not seller or not (organization is None or isinstance(organization, str)):
            raise Denied('source_unavailable', 503)
        if seller == buyer:
            raise Denied('own_listing', 409)
        watch = await self._watch(listing)
        return {'id': 'l-' + listing + '-' + buyer, 'kind': 'listing', 'subject_id': listing, 'watch_id': listing,
                'organization_id': organization, 'source_revision': 1, 'quote_revision': None, 'policy_revision': 1,
                'original_work_id': None, 'active_support': False, 'paid_held': False,
                'members': [{'actor_id': buyer, 'organization_id': None, 'joined_at': OPENED, 'left_at': None},
                            {'actor_id': seller, 'organization_id': organization, 'joined_at': OPENED, 'left_at': None}]}, watch

    def _order_snapshot(self, order):
        return {'id': 'o-' + order['id'], 'kind': 'order', 'subject_id': order['id'], 'watch_id': order['watch_id'],
                'organization_id': order.get('organization_id'), 'source_revision': max(1, int(order['revision'])),
                'quote_revision': None, 'policy_revision': 1, 'original_work_id': None,
                'active_support': order['state'] in ACTIVE, 'paid_held': order['state'] == 'paid_held',
                'members': [{'actor_id': order['buyer_id'], 'organization_id': None, 'joined_at': OPENED, 'left_at': None},
                            {'actor_id': order['seller_id'], 'organization_id': order.get('organization_id'), 'joined_at': OPENED, 'left_at': None}]}

    async def _labels(self, watch_id, watch=None):
        """Display labels only. A missing public page leaves them empty and never blocks a conversation."""
        if watch is None:
            try:
                watch = await self._watch(watch_id)
            except Denied:
                watch = None
        if not isinstance(watch, dict):
            return {}
        seller = watch.get('seller') if isinstance(watch.get('seller'), dict) else {}
        return {key: value for key, value in (('watch_title', watch.get('title')), ('seller_name', seller.get('display_name')))
                if isinstance(value, str) and value}

    @staticmethod
    def _facts(snapshot, thread, actor, organization, labels):
        member = any(m['actor_id'] == actor and m.get('organization_id') == organization for m in snapshot['members'])
        if snapshot['kind'] == 'listing':
            # Stored members come back sorted; a listing conversation names its buyer in its own id.
            buyer = snapshot['id'][len('l-' + snapshot['subject_id'] + '-'):]
        else:
            buyer = snapshot['members'][0]['actor_id']
        context = {'role': 'buyer' if actor == buyer else 'seller', 'watch_title': labels.get('watch_title'),
                   'counterpart': labels.get('seller_name') if actor == buyer else None}
        return {'state': 'authorized' if member else 'denied', 'actor_id': actor, 'organization_id': organization,
                'thread_id': snapshot['id'], 'subject_id': snapshot['subject_id'], 'watch_id': snapshot['watch_id'],
                'subject_organization_id': snapshot['organization_id'], 'current_member': member,
                **{key: thread[key] for key in ('source_revision', 'quote_revision', 'policy_revision', 'paid_held', 'active_support')},
                'context': context}

    async def open(self, actor, organization, kind, subject):
        if not IDENTIFIER.match(subject):
            raise Denied('not_found', 404)
        if kind == 'listing':
            snapshot, watch = await self._listing_snapshot(subject, actor)
            shown = subject
            if (watch or {}).get('sale_state') not in ('available', 'not_started') and await self.store.thread(snapshot['id']) is None:
                # A new conversation is for a watch still on sale; an existing one stays open.
                raise Denied('unavailable', 409)
        elif kind == 'order':
            order = await self._order(subject)
            if order is None:
                raise Denied('not_found', 404)
            snapshot, watch = self._order_snapshot(order), None
            # The public page belongs to the listing; the order's watch id names the physical watch.
            shown = order.get('listing_id') or order['watch_id']
        else:
            raise Denied('unsupported', 422)
        if snapshot['organization_id'] is not None:
            # A business's staff cannot read these yet, so nobody is invited to write into silence.
            raise Denied('unsupported', 422)
        if not any(m['actor_id'] == actor and m['organization_id'] == organization for m in snapshot['members']):
            raise Denied('scope')
        labels = await self._labels(shown, watch)
        thread = await self.store.provision(snapshot, labels)
        return {**snapshot, 'authority': self._facts(snapshot, thread, actor, organization, labels)}

    async def current(self, actor, organization, thread_id):
        stored = await self.store.thread(thread_id)
        if stored is None:
            raise Denied('membership')
        thread, labels, members = stored
        if thread['kind'] == 'listing':
            # Membership is fixed when the buyer opens it: that buyer and the listing's seller.
            snapshot = {**{key: thread[key] for key in KEYS}, 'members': members}
        elif thread['kind'] == 'order':
            order = await self._order(thread['subject_id'])
            if order is None:
                raise Denied('membership')
            snapshot = self._order_snapshot(order)
            thread = await self.store.provision(snapshot)
        else:
            raise Denied('unsupported', 422)
        return self._facts(snapshot, thread, actor, organization, labels)

    async def listing(self, actor, organization, cursor, limit):
        ids, total = await self.store.mine(actor, organization, cursor, limit)
        gate = asyncio.Semaphore(4)

        async def checked(thread_id):
            # A few at a time, so one page never drains the shared database pool.
            async with gate:
                return await self.current(actor, organization, thread_id)
        answers = await asyncio.gather(*(checked(i) for i in ids), return_exceptions=True)
        items = []
        for thread_id, facts in zip(ids, answers):
            if isinstance(facts, Denied) and facts.status != 503:
                continue
            if isinstance(facts, BaseException):
                raise Denied('source_unavailable', 503)
            thread, _, members = await self.store.thread(thread_id)
            items.append({**{key: thread[key] for key in KEYS}, 'members': members, 'authority': facts})
        return {'items': items, 'total': total, 'next_cursor': cursor + len(ids) if cursor + len(ids) < total else None}
