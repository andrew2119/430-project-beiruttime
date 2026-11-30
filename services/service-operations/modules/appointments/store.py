"""Durable visits in the service database, with one immutable receipt for each operation."""
from datetime import timedelta, timezone
from uuid import NAMESPACE_URL, uuid5

import asyncpg

from bt_contracts.service.appointments.v1 import Command, Visit, VisitSummary
from bt_runtime.app.db import unit_of_work
from .model import Rejected, resolve

OPEN_VISITS = 5
CARE_WATCH = uuid5(NAMESPACE_URL, 'beirut-time:appointments:care-watch')
EXACT = ('purpose', 'civil_time', 'duration_minutes', 'repeated_time_confirmed')
BINDINGS = ('source_revision', 'policy_revision', 'quote_id', 'quote_revision', 'assignment_revision')


def binding(choice, actor):
    """What a command must repeat exactly, taken from the customer's saved service choice."""
    return {'subject_id': choice['id'], 'watch_id': uuid5(CARE_WATCH, str(choice['id'])), 'actor_id': actor,
            'organization_id': choice['organization_id'], 'source_revision': choice['revision'],
            'policy_revision': 1, 'assignment_revision': 1, 'quote_id': None, 'quote_revision': None}


async def execute(pool, command: Command, *, for_business: bool, business, now):
    """The caller has already proved who is asking; everything stored is checked under one lock."""
    try:
        async with unit_of_work(pool, lock_key=f'appointments:{command.organization_id}') as tx:
            return await apply(tx, command, for_business, business, now)
    except asyncpg.UniqueViolationError:
        raise Rejected('duplicate_conflict') from None


async def replayed(pool, command: Command):
    """The stored answer to this exact change, whatever has happened to the business since."""
    async with pool.acquire(timeout=2) as conn:
        result = await conn.fetchval('''SELECT result FROM appointment_receipts
            WHERE operation_id=$1 AND actor_id=$2 AND command=$3''',
            command.operation_id, command.actor_id, command.model_dump_json())
    return Visit.model_validate_json(result) if result else None


async def apply(tx, command, for_business, business, now):
    actor, encoded = command.actor_id, command.model_dump_json()
    receipt = await tx.fetchrow('SELECT actor_id,command,result FROM appointment_receipts WHERE operation_id=$1',
                                command.operation_id)
    if receipt:
        if receipt['actor_id'] != actor or receipt['command'] != encoded:
            raise Rejected('duplicate_conflict')
        return Visit.model_validate_json(receipt['result'])
    row = await tx.fetchrow('SELECT * FROM appointment_visits WHERE id=$1 FOR UPDATE', command.appointment_id)
    prior = Visit.model_validate_json(row['body']) if row else None
    if command.kind == 'request':
        if row:
            raise Rejected('appointment_exists')
    else:
        if (not row or row['organization_id'] != command.organization_id
                or (not for_business and row['customer_id'] != actor)):
            raise Rejected('not_found', 404)
        if (prior.subject_id, prior.watch_id) != (command.subject_id, command.watch_id):
            raise Rejected('denied', 403)
        if prior.revision != command.expected_revision:
            raise Rejected('stale_revision')
        if prior.state == 'cancelled':
            raise Rejected('cancelled')
    # Cancelling stays possible after the saved choice or the business has changed.
    if command.kind != 'cancel':
        customer = row['customer_id'] if for_business else actor
        if for_business and customer == actor:
            raise Rejected('denied', 403)
        # Only this customer's own choice is read, so nobody learns where another person's choice points.
        choice = await tx.fetchrow('''SELECT * FROM directory_choices
            WHERE id=$1 AND actor_id=$2 AND organization_id=$3 FOR SHARE''',
            command.subject_id, customer, command.organization_id)
        if not choice:
            raise Rejected('choice_changed')
        current = binding(choice, actor)
        if command.watch_id != current['watch_id']:
            raise Rejected('denied', 403)
        # A confirmation repeats the stored visit (checked below); a later edit of the same choice
        # does not strand a request the business can still see.
        if command.kind != 'confirm' and any(getattr(command, name) != current[name] for name in BINDINGS):
            raise Rejected('stale_revision')
    instant = resolve(command)
    if command.kind != 'cancel' and instant <= now:
        raise Rejected('elapsed')
    if command.kind in ('confirm', 'cancel'):
        fields = EXACT + (BINDINGS if command.kind == 'confirm' else ())
        if any(getattr(prior, name) != getattr(command, name) for name in fields) or prior.instant != instant:
            raise Rejected('stale_revision')
    end = instant + timedelta(minutes=command.duration_minutes)
    if command.kind in ('request', 'reschedule'):
        # A person whose first answer was lost and who asks again never gets a second visit,
        # and moving a visit stays inside the same limits as asking for one.
        if await tx.fetchval("""SELECT 1 FROM appointment_visits WHERE customer_id=$1 AND organization_id=$2
                AND state<>'cancelled' AND starts_at=$3 AND id<>$4 LIMIT 1""",
                actor, command.organization_id, instant, command.appointment_id):
            raise Rejected('already_requested')
        waiting = await tx.fetchval("""SELECT count(*) FROM appointment_visits
            WHERE customer_id=$1 AND organization_id=$2 AND state<>'cancelled' AND ends_at>$3 AND id<>$4""",
            actor, command.organization_id, now, command.appointment_id)
        if waiting >= OPEN_VISITS:
            raise Rejected('too_many_visits')
    if command.kind == 'confirm':
        if prior.state != 'requested':
            raise Rejected('confirmation_conflict')
        if await tx.fetchval("""SELECT 1 FROM appointment_visits WHERE id<>$1 AND organization_id=$2
                AND state='confirmed' AND starts_at<$3 AND ends_at>$4 LIMIT 1""",
                command.appointment_id, command.organization_id, end, instant):
            raise Rejected('slot_conflict')
    state = {'request': 'requested', 'reschedule': 'requested',
             'confirm': 'confirmed', 'cancel': 'cancelled'}[command.kind]
    data = command.model_dump(exclude={'kind', 'selected_instant'})
    if command.kind == 'cancel':
        data.update({name: getattr(prior, name) for name in BINDINGS})
    visit = Visit(**data, instant=instant.astimezone(timezone.utc), state=state,
                  revision=command.expected_revision + 1,
                  confirmed_by=actor if state == 'confirmed' else None,
                  pending_reason='business_confirmation' if state == 'requested' else None,
                  next_actor='business' if state == 'requested' else 'none',
                  next_review_at=now + timedelta(hours=24) if state == 'requested' else None)
    result = visit.model_dump_json()
    if command.kind == 'request':
        await tx.execute("""INSERT INTO appointment_visits
            (id,case_id,customer_id,organization_id,business_name,state,revision,starts_at,ends_at,body)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)""",
            visit.appointment_id, visit.subject_id, actor, visit.organization_id, business.public_name,
            state, visit.revision, instant, end, result)
    else:
        await tx.execute("""UPDATE appointment_visits SET state=$2,revision=$3,starts_at=$4,ends_at=$5,
            body=$6::jsonb,updated_at=clock_timestamp() WHERE id=$1""",
            visit.appointment_id, state, visit.revision, instant, end, result)
    await tx.execute("""INSERT INTO appointment_receipts(operation_id,appointment_id,actor_id,command,result)
        VALUES($1,$2,$3,$4,$5::jsonb)""", command.operation_id, visit.appointment_id, actor, encoded, result)
    return visit


def summary(row):
    """A listed visit never says who the customer is or which person confirmed it."""
    visit = Visit.model_validate_json(row['body']).model_dump()
    return VisitSummary(business_name=row['business_name'],
                        **{name: visit[name] for name in VisitSummary.model_fields if name != 'business_name'})


async def mine(pool, customer, now):
    """Upcoming visits first, soonest at the top, so history never hides a current one."""
    async with pool.acquire(timeout=2) as conn:
        rows = await conn.fetch("""SELECT * FROM appointment_visits WHERE customer_id=$1
            ORDER BY (ends_at<=$2), (state='cancelled'), CASE WHEN ends_at>$2 THEN starts_at END,
            starts_at DESC, id LIMIT 100""", customer, now)
    return [summary(row) for row in rows]


async def for_organization(pool, organization, now):
    """Requests show only while the customer still names this business; agreed times stay on its list."""
    async with pool.acquire(timeout=2) as conn:
        rows = await conn.fetch("""SELECT v.* FROM appointment_visits v
            WHERE v.organization_id=$1 AND v.ends_at>$2 AND (v.state<>'requested' OR v.starts_at>$2 AND EXISTS (
                SELECT 1 FROM directory_choices c WHERE c.id=v.case_id AND c.organization_id=v.organization_id))
            ORDER BY array_position(ARRAY['requested','confirmed','cancelled'], v.state), v.starts_at, v.id
            LIMIT 500""", organization, now)
    return [summary(row) for row in rows]
