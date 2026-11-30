"""A business quotes one cleaning request: one member assesses, a different member approves."""
import json
from datetime import timedelta
from uuid import UUID, uuid5

from bt_contracts.service.cleaning.v1 import Quote, Result
from bt_runtime.app.db import unit_of_work
from .domain import Denied

VALID_FOR = timedelta(days=14)
CAPABILITY = 'cleaning'
SHOWN, READ = 50, 500


def quote_of(row, record: Result, capability_revision: int) -> Quote:
    body = json.loads(row['body'])
    total = body['price_minor']
    return Quote(
        quote_id=row['quote_id'], quote_revision=row['quote_revision'], request_revision=row['request_revision'],
        request_id=row['subject_id'], assessment_id=uuid5(row['quote_id'], 'assessment'), assessment_revision=1,
        assessor_id=row['assessor_id'], approver_id=row['approver_id'], assignment_revision=1,
        capability_revision=capability_revision, buyer_id=record.actor_id, watch_id=record.watch_id,
        organization_id=record.organization_id, line_id=uuid5(row['quote_id'], 'line'),
        scope='external_case_bracelet_cleaning', areas=record.areas, process=body['process'],
        limitations=body['limitations'], condition=record.condition,
        preservation_limits=record.preservation_limits, lead_time=body['lead_time'], terms=body['terms'],
        terms_revision=row['quote_revision'], currency='USD', base_minor=total, buyer_fee_minor=0,
        business_fee_minor=(total * 5 + 50) // 100, total_minor=total,
        expires_at=row['expires_at'], accepted_at=None)


async def newest_quote(connection, subject: UUID):
    return await connection.fetchrow(
        'SELECT * FROM l21_cleaning_quotes WHERE subject_id=$1 ORDER BY quote_revision DESC LIMIT 1', subject)


async def approved_quote(connection, record: Result, capability_revision: int, now) -> Quote | None:
    """Only the newest quote counts, and the customer sees it once approved, current and unexpired."""
    row = await newest_quote(connection, record.subject_id)
    if (row is None or row['approver_id'] is None or row['organization_id'] != record.organization_id
            or row['request_revision'] != record.revision or row['expires_at'] <= now):
        return None
    return quote_of(row, record, capability_revision)


def still_open_with(record: Result, case) -> bool:
    """An open request stays with the business only while the customer keeps it chosen for cleaning."""
    return (case is not None and case.request_id == record.subject_id
            and case.organization_id == record.organization_id and case.revision == record.source_revision
            and case.offers(CAPABILITY))


def shown_quote(row, record: Result, now):
    if record.state == 'accepted':
        # The agreement is the quote the customer accepted, whatever was written around it.
        kept = record.quote
        return {'quote_id': kept.quote_id, 'quote_revision': kept.quote_revision, 'assessor_id': kept.assessor_id,
                'approved': True, 'process': kept.process, 'limitations': kept.limitations,
                'lead_time': kept.lead_time, 'terms': kept.terms, 'price_minor': kept.total_minor}
    if row['quote_id'] is None or row['request_revision'] != record.revision or row['expires_at'] <= now:
        return None
    return {'quote_id': row['quote_id'], 'quote_revision': row['quote_revision'], 'assessor_id': row['assessor_id'],
            'approved': row['approver_id'] is not None, **json.loads(row['body'])}


async def business_requests(connection, cases, organization: UUID, now, official: bool):
    """Work waiting on the business first, then on the customer, then agreements from the newest.

    A business that is no longer official keeps its agreements and sees no open work."""
    rows = await connection.fetch('''SELECT r.result AS record, q.quote_id, q.quote_revision, q.assessor_id,
            q.approver_id, q.body, q.expires_at, q.request_revision
        FROM l21_cleaning_requests r LEFT JOIN LATERAL (SELECT * FROM l21_cleaning_quotes q
            WHERE q.subject_id=r.subject_id ORDER BY q.quote_revision DESC LIMIT 1) q ON true
        WHERE r.result->>'organization_id'=$1
        ORDER BY r.result->>'state'='accepted',
            CASE WHEN r.result->>'state'<>'accepted' THEN r.result->>'submitted_at' END,
            r.result->>'submitted_at' DESC LIMIT $2''', str(organization), READ)
    records = [(row, Result.model_validate_json(row['record'])) for row in rows]
    open_by = await cases.current_cases(
        connection, [r.actor_id for _, r in records if r.state != 'accepted']) if official else {}
    waiting, answered, agreed = [], [], []
    for row, record in records:
        if record.state != 'accepted' and not still_open_with(record, open_by.get(record.actor_id)):
            continue
        quote = shown_quote(row, record, now)
        group = agreed if record.state == 'accepted' else answered if quote and quote['approved'] else waiting
        group.append({'request_id': record.subject_id, 'revision': record.revision, 'state': record.state,
                      'areas': record.areas, 'condition': record.condition,
                      'preservation_limits': record.preservation_limits, 'submitted_at': record.submitted_at,
                      'quote': quote})
    return (waiting + answered + agreed)[:SHOWN]


async def open_record(tx, subject: UUID, organization: UUID) -> Result:
    raw = await tx.fetchval('SELECT result FROM l21_cleaning_requests WHERE subject_id=$1 FOR UPDATE', subject)
    record = Result.model_validate_json(raw) if raw else None
    if record is None or record.organization_id != organization:
        raise Denied('denied')
    return record


async def require_open(tx, cases, record: Result):
    """Holds the customer's choice and the business profile until this write commits."""
    if not still_open_with(record, await cases.current_case(tx, record.actor_id, lock=True)):
        raise Denied('stale_source')


async def propose(pool, cases, organization: UUID, subject: UUID, actor: UUID, quote_id: UUID,
                  request_revision: int, body: dict, clock):
    encoded = json.dumps(body, sort_keys=True, ensure_ascii=False)
    async with unit_of_work(pool, lock_key='cleaning:' + str(subject)) as tx:
        record = await open_record(tx, subject, organization)
        prior = await tx.fetchrow('SELECT * FROM l21_cleaning_quotes WHERE quote_id=$1', quote_id)
        if prior:
            if (prior['subject_id'] != subject or prior['assessor_id'] != actor
                    or prior['request_revision'] != request_revision or json.loads(prior['body']) != body):
                raise Denied('operation_conflict')
            return
        if record.state == 'accepted':
            raise Denied('accepted_scope_locked')
        await require_open(tx, cases, record)
        if record.revision != request_revision:
            raise Denied('stale_revision')
        number = await tx.fetchval(
            'SELECT COALESCE(MAX(quote_revision),0)+1 FROM l21_cleaning_quotes WHERE subject_id=$1', subject)
        await tx.execute('''INSERT INTO l21_cleaning_quotes(quote_id,subject_id,organization_id,request_revision,
            quote_revision,assessor_id,body,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)''',
            quote_id, subject, organization, request_revision, number, actor, encoded, clock() + VALID_FOR)


async def approve(pool, cases, organization: UUID, subject: UUID, actor: UUID, quote_id: UUID, clock):
    async with unit_of_work(pool, lock_key='cleaning:' + str(subject)) as tx:
        record = await open_record(tx, subject, organization)
        row = await tx.fetchrow('SELECT * FROM l21_cleaning_quotes WHERE quote_id=$1 AND subject_id=$2',
                                quote_id, subject)
        if row is None:
            raise Denied('denied')
        if row['assessor_id'] == actor:
            raise Denied('second_person_required')
        if row['approver_id'] is not None:
            if row['approver_id'] != actor:
                raise Denied('already_approved')
            return
        if record.state == 'accepted':
            raise Denied('accepted_scope_locked')
        await require_open(tx, cases, record)
        if ((await newest_quote(tx, subject))['quote_id'] != quote_id
                or record.revision != row['request_revision'] or row['expires_at'] <= clock()):
            raise Denied('stale_quote')
        await tx.execute('UPDATE l21_cleaning_quotes SET approver_id=$2 WHERE quote_id=$1', quote_id, actor)
