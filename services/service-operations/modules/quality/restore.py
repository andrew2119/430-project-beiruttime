"""Verify quality preservation against the same restored database set."""
import asyncio
import json
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from uuid import UUID

from asyncpg import PostgresError, UndefinedFunctionError, UndefinedTableError

from service_app.repair_scope import repair_scope_current
from service_app.sources import accepted_payment_matches, assigned_custody, quality_quote_matches

from .core import Refused, contract
from .postgres import decoded
from .provider import check_job_scope, repair_binding, timestamp


async def preservation(service_db, orders_db, operation_ids):
    """Verify retained quality and current Orders facts in read-only snapshots.

    The caller supplies both connections from the same restore set. Authority
    is read from the same Orders snapshot as custody and payment.
    """
    async with service_db.transaction(isolation='repeatable_read', readonly=True):
        bindings = await service_db.fetch("""
            SELECT p.operation_id, o.organization, (o.command->>'watch_id')::uuid AS watch_id,
                   o.command, s.source_revision,
                   p.current_checks_preserved AS acknowledgement_checks,
                   s.custody_order_id, s.custody_receipt_id, s.custody_revision, s.custody_received_at
            FROM public.quality_local_checks_v1($1::text[]) p
            JOIN public.quality_operations o ON o.operation = p.operation_id::uuid
            JOIN public.quality_verified_sources s ON s.operation = o.operation
            ORDER BY p.operation_id
            """, operation_ids)
        if not bindings:
            return []

        async with orders_db.transaction(isolation='repeatable_read', readonly=True):
            current = await current_job_custody(
                orders_db, [row['custody_receipt_id'] for row in bindings])
            custody = {row['id']: row for row in current}
            return [await verify(row, custody.get(row['custody_receipt_id']), orders_db, service_db)
                    for row in bindings]


@asynccontextmanager
async def orders_snapshot(service_db, orders_db, operation_ids):
    """Read verified Orders bindings for the read-only preservation query."""
    async with service_db.transaction(isolation='repeatable_read', readonly=True):
        bindings = await orders_snapshot_bindings(service_db, orders_db, operation_ids)
        yield service_db, bindings


async def orders_snapshot_bindings(service_db, orders_db, operation_ids):
    bindings = await service_db.fetch("""
        SELECT o.operation, o.organization, (o.command->>'watch_id')::uuid AS watch_id,
               o.command, sha256(convert_to(o.command::text, 'UTF8')) AS command_digest,
               s.source_revision, s.custody_order_id, s.custody_receipt_id,
               s.custody_revision, s.custody_received_at
        FROM public.quality_receipt_preservation_v1($1::text[]) p
        JOIN public.quality_operations o ON o.operation = p.operation_id::uuid
        JOIN public.quality_verified_sources s ON s.operation = o.operation
        """, operation_ids)
    if not bindings:
        return '[]'
    async with orders_db.transaction(isolation='repeatable_read', readonly=True):
        current = await current_job_custody(orders_db, [row['custody_receipt_id'] for row in bindings])
        custody = {row['id']: row for row in current}
        rows = []
        for row in bindings:
            fact = custody.get(row['custody_receipt_id'])
            current_custody, current_authority = await verify_authority(
                row, fact, orders_db, service_db)
            if current_custody:
                rows.append(dict(
                    operation=str(row['operation']), command_digest=row['command_digest'].hex(),
                    source_revision=row['source_revision'], order_id=str(fact['order_id']),
                    receipt_id=str(fact['id']), receipt_revision=fact['revision'],
                    received_at=fact['occurred_at'].isoformat(), organization=str(fact['organization_id']),
                    watch_id=str(fact['watch_id']), order_kind=fact['order_kind'],
                    quote_id=str(fact['quote_id']) if fact['quote_id'] is not None else None,
                    quote_revision=fact['quote_revision'], order_ready=fact['order_ready'] is True,
                    authority_current=current_authority,
                ))
    return json.dumps(rows)


async def current_job_custody(orders_db, receipt_ids):
    try:
        async with orders_db.transaction():
            return await orders_db.fetch("""
                SELECT i.id, o.id AS order_id,
                       o.organization_id, o.watch_id, i.revision,
                       i.occurred_at,
                       o.quote_id, q.quote_revision, o.buyer_id, o.order_kind, o.total_minor,
                       (o.currency = 'USD' AND NOT o.is_demo AND o.state = 'paid_held'
                        AND w.source_id = o.id AND w.status = 'reserved'
                        AND o.total_minor > 0
                        AND q.snapshot->'payable_minor' = to_jsonb(o.total_minor)
                        AND EXISTS (
                            SELECT 1 FROM public.l13_journal_groups j
                            WHERE j.order_id = o.id
                              AND j.total_minor = o.total_minor AND j.currency = o.currency
                        )
                        AND NOT EXISTS (
                            SELECT 1 FROM public.l13_money_operations m
                            WHERE m.order_id = o.id AND m.state <> 'declined'
                                AND m.kind IN ('refund', 'release')
                        )
                        AND NOT EXISTS (
                            SELECT 1 FROM public.l13_money_reconciliations m
                            WHERE m.order_id = o.id
                        )) AS order_ready
                FROM public.l08_intake i
                JOIN public.l08_orders o ON o.id = i.order_id
                JOIN public.l08_watches w ON w.id = o.watch_id
                LEFT JOIN public.l13_order_quotes q ON q.order_id = o.id AND q.quote_id = o.quote_id
                WHERE i.id = ANY($1::uuid[]) AND o.organization_id IS NOT NULL
                  AND i.id = (
                      SELECT latest.id FROM public.l08_intake latest
                      WHERE latest.order_id = i.order_id
                      ORDER BY latest.revision DESC LIMIT 1
                  )
                """, receipt_ids)
    except UndefinedTableError:
        return []


async def verify(row, custody, orders_db, service_db):
    command = contract.Record.model_validate(decoded(row['command']))
    custody_preserved, authority_current = await verify_authority(
        row, custody, orders_db, service_db, command=command)
    order_ready = (custody_preserved and custody['order_ready'] is True
                   and custody['order_kind'] in ('service_job', 'customization_job')) and (
        custody['quote_id'], custody['quote_revision'],
    ) == (command.quote_id, command.quote_revision)
    current_checks = (order_ready and row['acknowledgement_checks']
                      and authority_current)
    return dict(operation_id=row['operation_id'], passed=current_checks,
                actual_receipt_preserved=True, current_checks_preserved=current_checks,
                custody_preserved=custody_preserved)


async def verify_authority(row, custody, orders_db, service_db, *, command=None):
    receipt_matches = custody is not None and (
        custody['id'], custody['order_id'], custody['organization_id'], custody['watch_id'],
        custody['revision'], custody['occurred_at'],
    ) == (
        row['custody_receipt_id'], row['custody_order_id'], row['organization'], row['watch_id'],
        row['custody_revision'], row['custody_received_at'],
    )
    if not receipt_matches:
        return False, False
    if command is None:
        command = contract.Record.model_validate(decoded(row['command']))
    try:
        return await authority_preserved(
            orders_db, command, row, custody['buyer_id'],
            order_total_minor=custody['total_minor'], service_db=service_db,
            order_kind=custody['order_kind'])
    except UndefinedFunctionError:
        # The latest Orders receipt is independently verifiable in this snapshot.
        return True, False


async def authority_preserved(orders_db, command, row, buyer_id, *,
                              order_total_minor, service_db=None, order_kind=None):
    custody_current = False
    try:
        # Isolate unavailable authority reads so a failed read cannot abort
        # the Orders snapshot or prevent verification of other operations.
        async with orders_db.transaction():
            async with asyncio.timeout(1.2):
                facts = decoded(await orders_db.fetchval(
                    'SELECT public.service_quality_authority_v1($1::uuid,$2::uuid,$3::uuid)',
                    command.job_id, command.actor_id, command.organization_id))
        if not isinstance(facts, dict) or any(
                UUID(facts[key]) != getattr(command, key)
                for key in ('job_id', 'actor_id', 'organization_id', 'watch_id')):
            return False, False
        now = datetime.now(timezone.utc)
        custody = assigned_custody(facts, row['custody_order_id'], command.organization_id, now)
        custody_current = (
            UUID(facts['order_id']) == row['custody_order_id']
            and (custody.id, custody.revision, custody.received_at) == (
                row['custody_receipt_id'], row['custody_revision'], row['custody_received_at'])
            and timestamp.validate_python(facts['checked_at']) <= now
            < timestamp.validate_python(facts['valid_until'])
        )
        if not custody_current:
            return False, False
        check_job_scope(facts, command)
        required_tests = {
            UUID(line): frozenset(keys) for line, keys in facts['required_tests'].items()
        }
        retained_tests = {line.line_id: frozenset(test.key for test in line.tests)
                          for line in command.lines}
        checks_match = (
            quality_quote_matches(facts)
            and accepted_payment_matches(facts['accepted_quote'], order_total_minor)
            and UUID(facts['accepted_quote']['buyer_id']) == buyer_id
            and facts['work_state'] == 'authorized'
            and facts['incident_open'] is False
            and all(facts[key] is True for key in (
                'accepted_current', 'commitment_current', 'payment_held', 'custody_current'))
            and type(facts['source_revision']) is int
            and facts['source_revision'] == row['source_revision']
            and {UUID(line) for line in facts['required_line_ids']} == retained_tests.keys()
            and required_tests == retained_tests
        )
        if checks_match and order_kind == 'service_job':
            checks_match = await repair_scope_current(
                service_db, command, row['source_revision'], repair_binding(facts, buyer_id), retained_tests)
        return custody_current, checks_match
    except UndefinedFunctionError:
        raise
    except (PostgresError, ConnectionError, TimeoutError, Refused, KeyError, TypeError, ValueError, AttributeError):
        return custody_current, False
