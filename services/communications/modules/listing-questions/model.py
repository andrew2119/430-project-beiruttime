"""Durable listing questions with current scoped authorization supplied by the host."""
import asyncio
import json
import re
import unicodedata
from datetime import datetime, timezone

import asyncpg

# A listing's commands and an operation reference each serialize on one transaction lock.
LISTING_LOCK = 'l18.listing-questions.listing:'
OPERATION_LOCK = 'l18.listing-questions.operation:'


def normalized(text):
    return ' '.join(unicodedata.normalize('NFKC', text).casefold().split())


# What the built-in check holds: an email address or link, a phone number and identity-document words.
CONTACT = re.compile(r'@|https?://|www\.|passport|هوية|جواز|هاتف', re.I)
# A bare domain or short link: a dot-separated host ending in a known top-level part, with or without a path
# (instagram.com/watchdealer, t.me/watchdealer, dealer.lb). Endings that are everyday words or abbreviations are
# left out, so "Ref. 5513", "39.5 mm" and "e.g. the box" stay ordinary text.
TOP_LEVEL = ('com', 'net', 'org', 'info', 'biz', 'io', 'co', 'me', 'app', 'dev', 'xyz', 'link', 'site', 'online', 'shop',
             'store', 'live', 'page', 'ly', 'gl', 'gg', 'tv', 'ai', 'lb', 'ae', 'sa', 'qa', 'kw', 'eg', 'jo', 'uk', 'eu',
             'fr', 'de', 'ch', 'ca', 'au', 'ru', 'tr')
HOST = re.compile(r'(?<![a-z0-9.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:' + '|'.join(TOP_LEVEL) + r')(?![a-z0-9-])', re.I)
# Seven or more digits in a row, with spaces, dots, dashes or brackets between them, are read as a phone number...
PHONE = re.compile(r'(?:\+?\d[\s().-]*){7,}')
SEPARATORS = ' \t\n\r\f\v().-'
# ...unless the whole run is something else: only ranges of years (2019-2020, 2018 - 2022), or one price grouped in
# thousands with dots (1.500.000) with a currency word or sign next to it. Judging the whole run means a country
# code or other digits in front, in any spacing or bracket, keep a number such as (+961) 70.123.456 held, and without
# a currency 70.123.456 is a phone number.
YEARS = re.compile(r'(?:19|20)\d\d\s*-\s*(?:19|20)\d\d(?:[\s().-]+(?:19|20)\d\d\s*-\s*(?:19|20)\d\d)*')
# A price may also be written without grouping (1500000 LBP), but not in the shape of a 961 country code and number.
PRICE = re.compile(r'[1-9]\d{0,2}(?:\.\d{3}){2,}|(?!961\d{7,8}$)[1-9]\d{6,9}')
CURRENCY = r'(?:(?<![a-z])(?:lbp|usd|l\.l\.?)(?![a-z])|\$|ل\.ل\.?|ليرة|دولار)'
# The currency must belong to this number: in "Ring 70123456 $500" or "500 USD 70123456" it belongs to the other one.
CURRENCY_AFTER = re.compile(r'[\s()]*' + CURRENCY + r'(?!\s*\d)', re.I)
CURRENCY_BEFORE = re.compile(r'(?:^|[^\d\s])\s*' + CURRENCY + r'[\s()]*$', re.I)
# A contact word right before the group, with only spaces, a colon or a dash between, makes it a number even with a
# currency word beside it (WhatsApp 70.123.456 USD, Call: 71.234.567 LBP); "Call me about the 1.500.000 LBP price"
# has other words between and stays a price.
# The word for "number" counts only with "my" or a contact word (Phone number, My no., رقمي, رقم الواتساب): on its
# own it is also the everyday word for the final price ("شو آخر رقم 1.500.000 ليرة؟", "Final number 1.500.000 LBP?").
# An Arabic contact word may carry an attached "my" or "our" (موبايلي, واتسابنا).
CONTACT_WORD = (r'(?:(?<![a-z])(?:(?:whats\s*app|viber|telegram|call|ring|contact|reach|phone|telephone|tel|mobile|text)(?:\s*(?:number|no\.?))?'
                r'|my\s+(?:number|no\.?))(?![a-z])'
                r'|(?:واتس(?:\s*اب)?|اتصل|هاتف|موبايل|خلي?وي|تلي?فون|جوال)(?:ي|نا)?|(?<!ال)رقم(?:ي|نا))')
# A short link such as "me on", "is" or "على" may stand between the contact word and the number.
CONTACT_BEFORE = re.compile(CONTACT_WORD + r'(?:\s+(?:me|us|بي|بنا))?(?:\s+(?:on|at|is|هو|على))?[\s:()-]*$', re.I)
# A short head, a slash, then six or more digits is a Lebanese way to write a number (03/123456, 70/123456); dates
# (12/05/2019) and sizes (1/2) have no such tail.
SLASHED = re.compile(r'(?<![\d/])\+?\d{1,3}\s*/\s*\d(?:[\s.-]?\d){5,}')


# Digits grouped with commas are usually a price (1,500,000), so they are judged on their own: a contact word right
# before them, a country code, a leading zero or groups that are not thousands or years make them a phone number.
COMMA_RUN = re.compile(r'(?:\+?\d[\s().,-]*){7,}')
COMMA_GROUP = re.compile(r'\d(?:,?\d){6,}')
THOUSANDS = re.compile(r'[1-9]\d{0,2}(?:,\d{3})+|(?:19|20)\d\d(?:,(?:19|20)\d\d)+')


def plain(text):
    """The same text with one form for every digit, dash, comma and slash, and without invisible characters."""
    out = []
    for char in unicodedata.normalize('NFKC', text):
        kind = unicodedata.category(char)
        if kind == 'Cf' or char in '\ufe0f\u20e3':
            continue
        if kind == 'Nd':
            char = str(unicodedata.decimal(char))
        elif kind == 'Pd' or char == '\u2212':
            char = '-'
        elif char in '\u060c\u066c':
            char = ','
        elif char == '\u2044':
            char = '/'
        out.append(char)
    return ''.join(out)


def comma_phone(text):
    for run in COMMA_RUN.finditer(text):
        if ',' not in run.group().rstrip(SEPARATORS + ','):
            continue
        digits = re.sub(r'\D', '', run.group())
        if ('+' in run.group() or digits.startswith('0') or (digits.startswith('961') and len(digits) >= 10)
                or CONTACT_BEFORE.search(text, 0, run.start())):
            return True
    return any(',' in group.group() and not THOUSANDS.fullmatch(group.group()) for group in COMMA_GROUP.finditer(text))


def not_a_phone(text, run):
    # A run starts on a digit or "+" and may end on separators, which belong to the text after it.
    digits = run.group().rstrip(SEPARATORS)
    if YEARS.fullmatch(digits):
        return True
    return bool(PRICE.fullmatch(digits) and not CONTACT_BEFORE.search(text, 0, run.start())
                and (CURRENCY_AFTER.match(text, run.start() + len(digits)) or CURRENCY_BEFORE.search(text, 0, run.start())))


def sensitive(text):
    text = plain(text)
    return bool(CONTACT.search(text) or HOST.search(text) or SLASHED.search(text) or comma_phone(text)
                or any(not not_a_phone(text, run) for run in PHONE.finditer(text)))


class Rejected(Exception):
    pass


class Questions:
    def __init__(self, pool, authority, assessment=None):
        self.pool = pool
        self.authority = authority
        self.assessment = assessment

    async def access(self, actor, organization, listing):
        try:
            scope = await asyncio.wait_for(self.authority(actor, organization, listing), 1.2)
        except (TimeoutError, OSError):
            raise Rejected('unavailable') from None
        if not isinstance(scope, dict) or type(scope.get('allowed')) is not bool:
            raise Rejected('unavailable')
        if not scope['allowed']:
            raise Rejected('denied')
        if any(not isinstance(scope.get(key), str) or not scope[key] for key in ('watch_id', 'seller_id')) or type(scope.get('revision')) is not int or scope['revision'] < 0:
            raise Rejected('unavailable')
        for permission in ('can_ask', 'can_answer', 'can_report', 'assigned_moderator', 'moderates_listing'):
            if permission in scope and type(scope[permission]) is not bool:
                raise Rejected('unavailable')
        assignments = scope.get('assigned_question_ids', [])
        if not isinstance(assignments, list) or len(assignments) > 1000 or any(not isinstance(key, str) or not 1 <= len(key) <= 200 for key in assignments):
            raise Rejected('unavailable')
        return scope

    @staticmethod
    def moderates(scope, question):
        """A listing-wide moderator may review and hide any question on the listing; an assigned one only their questions."""
        return scope.get('assigned_moderator') is True and (
            scope.get('moderates_listing') is True or question in scope.get('assigned_question_ids', []))

    async def listing(self, actor, organization, listing, page=0, match=None):
        scope = await self.access(actor, organization, listing)
        if type(page) is not int or not 0 <= page <= 50000:
            raise Rejected('invalid')
        where = "listing=$1 AND watch=$2 AND state='published'"
        args = [listing, scope['watch_id']]
        if match is not None:
            if not isinstance(match, str) or len(match) > 2000:
                raise Rejected('invalid')
            where += ' AND answer IS NOT NULL AND normalized=$3'
            args.append(normalized(match))
        moderator = bool(actor) and scope.get('assigned_moderator') is True
        listing_wide = moderator and scope.get('moderates_listing') is True
        assigned = scope.get('assigned_question_ids', []) if moderator else []
        can_moderate = moderator and (listing_wide or bool(assigned))
        async with self.pool.acquire(timeout=.5) as conn:
            # One snapshot, so a question reported meanwhile never appears both as published and as unlisted.
            async with conn.transaction(isolation='repeatable_read', readonly=True):
                total = await conn.fetchval('SELECT count(*) FROM l18_questions WHERE ' + where, *args)
                rows = await conn.fetch('SELECT * FROM l18_questions WHERE ' + where + f' ORDER BY id LIMIT 20 OFFSET ${len(args) + 1}', *args, page * 20)
                if listing_wide:
                    # Every question on the listing this moderator may review: never their own, their listing's or one they
                    # reported. Held and reported ones come first, newest first. On the list itself the shown page is also
                    # guaranteed a place within the limit; a check of earlier answers shows no review list.
                    order, first = '', []
                    if match is None:
                        order, first = 'q.id=ANY($4::text[]) DESC, ', [[r['id'] for r in rows]]
                    assigned = [r['id'] for r in await conn.fetch(
                        'SELECT picked.id FROM (SELECT q.id, q.state, q.created_at FROM l18_questions q WHERE q.listing=$1 AND q.watch=$2 AND $3 NOT IN (q.author, q.seller) '
                        'AND NOT EXISTS (SELECT 1 FROM l18_question_reports r WHERE r.question=q.id AND r.reporter=$3) '
                        f"ORDER BY {order}(q.state IN ('held', 'reported')) DESC, q.created_at DESC, q.id LIMIT 1000) AS picked "
                        "ORDER BY (picked.state IN ('held', 'reported')) DESC, picked.created_at DESC, picked.id",
                        listing, scope['watch_id'], actor, *first)]
                elif assigned and match is None:
                    # The same rule for an assigned moderator: only a question on this listing that the service opens for
                    # them, never their own, their listing's or one they reported.
                    assigned = [r['id'] for r in await conn.fetch(
                        'SELECT q.id FROM l18_questions q WHERE q.listing=$1 AND q.watch=$2 AND q.id=ANY($4::text[]) AND $3 NOT IN (q.author, q.seller) '
                        'AND NOT EXISTS (SELECT 1 FROM l18_question_reports r WHERE r.question=q.id AND r.reporter=$3) ORDER BY q.id',
                        listing, scope['watch_id'], actor, assigned)]
                # Questions nobody else is shown, such as held ones: a moderator opens them from here, never by a typed
                # reference. Their text goes only to someone who may review them, and only with the list itself.
                unlisted = [{'id': r['id'], 'question': r['question']} for r in await conn.fetch(
                    'SELECT q.id, CASE WHEN char_length(q.question)>200 THEN left(q.question,199)||\'…\' ELSE q.question END AS question '
                    "FROM l18_questions q WHERE q.listing=$1 AND q.watch=$2 AND q.state<>'published' "
                    'AND q.id=ANY($3::text[]) '
                    "ORDER BY q.state='hidden', q.created_at DESC, q.id",
                    listing, scope['watch_id'], assigned)] if assigned and match is None else []
        return {'items': [self.public(r) for r in rows], 'total': total, 'page': page, 'watch_id': scope['watch_id'], 'source_revision': scope['revision'], 'can_ask': scope.get('can_ask') is True, 'can_answer': actor == scope['seller_id'] and scope.get('can_answer') is True, 'can_moderate': can_moderate, 'assigned_question_ids': assigned, 'unlisted': unlisted}

    async def review(self, actor, organization, listing, question, reports_page=0, appeals_page=0):
        scope = await self.access(actor, organization, listing)
        if not self.moderates(scope, question):
            raise Rejected('denied')
        if any(type(page) is not int or not 0 <= page <= 50000 for page in (reports_page, appeals_page)):
            raise Rejected('invalid')
        async with self.pool.acquire(timeout=.5) as conn:
            row = await conn.fetchrow('SELECT * FROM l18_questions WHERE id=$1 AND listing=$2 AND watch=$3', question, listing, scope['watch_id'])
            reported = await conn.fetchval('SELECT 1 FROM l18_question_reports WHERE question=$1 AND reporter=$2 LIMIT 1', question, actor)
            if not row or actor in (row['author'], row['seller']) or reported:
                raise Rejected('denied')
            reports_total = await conn.fetchval('SELECT count(*) FROM l18_question_reports WHERE question=$1', question)
            appeals_total = await conn.fetchval('SELECT count(*) FROM l18_question_appeals WHERE question=$1', question)
            reports = await conn.fetch('SELECT reason,created_at FROM l18_question_reports WHERE question=$1 ORDER BY created_at DESC,operation DESC LIMIT 20 OFFSET $2', question, reports_page * 20)
            appeals = await conn.fetch('SELECT reason,created_at FROM l18_question_appeals WHERE question=$1 ORDER BY created_at DESC,operation DESC LIMIT 20 OFFSET $2', question, appeals_page * 20)
        return dict(self.public(row), state=row['state'], reports_total=reports_total, reports_page=reports_page, appeals_total=appeals_total, appeals_page=appeals_page,
                    reports=[{'reason': r['reason'], 'created_at': r['created_at'].isoformat()} for r in reports],
                    appeals=[{'reason': r['reason'], 'created_at': r['created_at'].isoformat()} for r in appeals])

    @staticmethod
    def public(row):
        return {k: row[k] for k in ('id', 'question', 'answer', 'seller', 'revision')}

    async def lookup(self, actor, organization, listing, operation):
        await self.access(actor, organization, listing)
        async with self.pool.acquire(timeout=.5) as conn:
            row = await conn.fetchrow('SELECT binding,result FROM l18_question_receipts WHERE operation=$1', operation)
        if not row:
            return {'state': 'pending', 'operation_id': operation}
        binding = json.loads(row['binding'])
        if (binding['actor_id'], binding['organization_id'], binding['listing_id']) != (actor, organization, listing):
            raise Rejected('denied')
        return json.loads(row['result'])

    async def command(self, actor, organization, listing, body):
        scope = await self.access(actor, organization, listing)
        required = {'operation_id', 'kind', 'watch_id', 'source_revision', 'expected_revision', 'question_id', 'text'}
        if not isinstance(body, dict) or set(body) != required or body['kind'] not in ('ask', 'answer', 'report', 'hide', 'appeal'):
            raise Rejected('invalid')
        if any(not isinstance(body[k], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,200}', body[k]) for k in ('operation_id', 'question_id', 'watch_id')):
            raise Rejected('invalid')
        text = body['text']
        if not isinstance(text, str) or not text.strip() or len(text) > 2000:
            raise Rejected('invalid')
        if any(type(body[k]) is not int or body[k] < 0 for k in ('source_revision', 'expected_revision')):
            raise Rejected('invalid')
        permission = {'ask': 'can_ask', 'answer': 'can_answer', 'report': 'can_report', 'hide': 'assigned_moderator', 'appeal': 'can_report'}[body['kind']]
        if scope.get(permission) is not True or (body['kind'] == 'answer' and actor != scope['seller_id']):
            raise Rejected('denied')
        if body['kind'] == 'hide' and not self.moderates(scope, body['question_id']):
            raise Rejected('denied')
        answering = body['kind'] == 'answer'
        # A held answer would take the whole question off the list, so an answer that would not be published is
        # refused up front and nothing is stored: the question stays as it was and the seller can rewrite it.
        if answering and sensitive(text):
            raise Rejected('answer_refused')
        publish = False
        if body['kind'] in ('ask', 'answer') and self.assessment and not sensitive(text):
            try:
                publish = await asyncio.wait_for(self.assessment(text, body['kind']), 1.2) is True
            except (TimeoutError, OSError):
                if answering:
                    raise Rejected('unavailable') from None
                publish = False
        if answering and not publish:
            raise Rejected('answer_refused')
        # Authority is rechecked after assessment and before any lock: no transaction waits on HTTP.
        scope = await self.access(actor, organization, listing)
        if scope.get(permission) is not True or (body['kind'] == 'answer' and actor != scope['seller_id']) or (body['kind'] == 'hide' and not self.moderates(scope, body['question_id'])):
            raise Rejected('denied')
        binding = json.dumps(dict(body, actor_id=actor, organization_id=organization, listing_id=listing), sort_keys=True)
        async with self.pool.acquire(timeout=.5) as conn:
            async with conn.transaction():
                await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', OPERATION_LOCK + body['operation_id'])
                await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', LISTING_LOCK + listing)
                old = await conn.fetchrow('SELECT binding,result FROM l18_question_receipts WHERE operation=$1', body['operation_id'])
                if old:
                    if old['binding'] != binding:
                        raise Rejected('conflict')
                    return json.loads(old['result'])
                result = await self.apply(conn, actor, listing, body, scope, publish)
                result.update(subject_id=listing, watch_id=body['watch_id'], actor_id=actor, organization_id=organization, expected_revision=body['expected_revision'], source_revision=body['source_revision'], pending_reason='content_review' if result['state'] == 'held' else None, next_actor='moderator' if result['state'] in ('held', 'reported') else None, next_review_at=None)
                await conn.execute('INSERT INTO l18_question_receipts(operation,binding,result) VALUES ($1,$2,$3::jsonb)', body['operation_id'], binding, json.dumps(result))
                event = {key: result[key] for key in ('schema_version', 'operation_id', 'question_id', 'state', 'revision')}
                await conn.execute('INSERT INTO l18_question_outbox(operation,payload) VALUES ($1,$2::jsonb)', body['operation_id'], json.dumps(event))
                return result

    async def apply(self, conn, actor, listing, body, scope, publish):
        if scope['watch_id'] != body['watch_id'] or scope['revision'] != body['source_revision']:
            raise Rejected('stale')
        kind, key, text = body['kind'], body['question_id'], body['text'].strip()
        row = await conn.fetchrow('SELECT * FROM l18_questions WHERE id=$1 AND listing=$2 FOR UPDATE', key, listing)
        now = datetime.now(timezone.utc)
        if kind == 'ask':
            if await conn.fetchval('SELECT 1 FROM l18_questions WHERE id=$1 AND listing<>$2', key, listing):
                raise Rejected('conflict')
            if row or body['expected_revision'] != 0:
                raise Rejected('stale')
            state = 'held' if not publish else 'published'
            await conn.execute('INSERT INTO l18_questions(id,listing,watch,author,seller,question,normalized,answer,state,revision) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8,1)',
                               key, listing, body['watch_id'], actor, scope['seller_id'], text, normalized(text), state)
            # An appeal needs the same permission its command is admitted with.
            revision, appealable = 1, state != 'published' and scope.get('can_report') is True
        else:
            if not row or row['watch'] != scope['watch_id']:
                raise Rejected('stale')
            # An appeal only adds a request for review, so a report or hide made after the party's receipt keeps it possible.
            expected = body['expected_revision']
            if not (1 <= expected <= row['revision'] if kind == 'appeal' else expected == row['revision']):
                raise Rejected('stale')
            revision, state = row['revision'] + 1, row['state']
            party = actor in (row['author'], row['seller'])
            if kind == 'answer':
                if actor != scope['seller_id'] or actor != row['seller'] or scope.get('can_answer') is not True:
                    raise Rejected('denied')
                if row['state'] != 'published' or not publish:
                    raise Rejected('denied')
                await conn.execute('UPDATE l18_questions SET answer=$1,revision=$2 WHERE id=$3', text, revision, key)
            elif kind == 'report':
                # A question already held or hidden is off the list; a report must not undo that decision.
                if row['state'] not in ('published', 'reported'):
                    raise Rejected('denied')
                await conn.execute('INSERT INTO l18_question_reports(operation,question,reporter,reason,created_at) VALUES ($1,$2,$3,$4,$5)', body['operation_id'], key, actor, text, now)
                state = 'reported'
            elif kind == 'appeal':
                if not party or row['state'] == 'published':
                    raise Rejected('denied')
                await conn.execute('INSERT INTO l18_question_appeals(operation,question,actor,reason,created_at) VALUES ($1,$2,$3,$4,$5)', body['operation_id'], key, actor, text, now)
            else:
                reported = await conn.fetchval('SELECT 1 FROM l18_question_reports WHERE question=$1 AND reporter=$2 LIMIT 1', key, actor)
                if scope.get('assigned_moderator') is not True or actor in (row['author'], row['seller']) or reported:
                    raise Rejected('denied')
                await conn.execute('INSERT INTO l18_question_audit(operation,actor,question,reason,created_at) VALUES ($1,$2,$3,$4,$5)', body['operation_id'], actor, key, text, now)
                state = 'hidden'
            if kind != 'answer':
                await conn.execute('UPDATE l18_questions SET state=$1,revision=$2 WHERE id=$3', state, revision, key)
            appealable = party and state != 'published' and scope.get('can_report') is True
        return {'schema_version': 'listing-questions.v1', 'operation_id': body['operation_id'], 'question_id': key, 'state': state, 'revision': revision,
                'appealable': appealable}


UNAVAILABLE = (TimeoutError, OSError, asyncpg.PostgresError, asyncpg.InterfaceError)
