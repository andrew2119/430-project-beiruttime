"""Bounded private delivery and transactional expiry removal."""
import asyncio
import json
import logging
from uuid import UUID

from bt_runtime.app.db import unit_of_work

from .exports import cleanup, cleanup_parts
from .scope import locked_operation
from .scheduled_retention import sweep
from .transport import process_source
from fastapi import HTTPException

logger = logging.getLogger(__name__)


async def tick(app):
    transport = getattr(app.state, 'data_request_relay', None)
    if transport is not None:
        await transport.tick()
    async with unit_of_work(app.state.pool) as tx:
        await tx.execute("""DELETE FROM identity_data_source_authority
            WHERE (operation_id,source,object_id) IN (
                SELECT operation_id,source,object_id FROM identity_data_source_authority
                WHERE settled_at IS NOT NULL
                  AND (settled_at AT TIME ZONE 'UTC') + interval '1 year' <= clock_timestamp() AT TIME ZONE 'UTC'
                ORDER BY (settled_at AT TIME ZONE 'UTC') + interval '1 year',operation_id,source,object_id LIMIT 100 FOR UPDATE SKIP LOCKED)""")
        await tx.execute("""DELETE FROM identity_possession_tombstones WHERE photo_id IN (
            SELECT photo_id FROM identity_possession_tombstones
            WHERE (removed_at AT TIME ZONE 'UTC') + interval '1 year' <= now() AT TIME ZONE 'UTC'
            ORDER BY removed_at,photo_id LIMIT 100 FOR UPDATE SKIP LOCKED)""")
        await tx.execute("""DELETE FROM identity_data_tombstones WHERE (source,object_id) IN (
            SELECT source,object_id FROM identity_data_tombstones
            WHERE (removed_at AT TIME ZONE 'UTC') + interval '1 year' <= clock_timestamp() AT TIME ZONE 'UTC'
            ORDER BY removed_at,source,object_id LIMIT 100 FOR UPDATE SKIP LOCKED)""")
        await tx.execute("""DELETE FROM identity_data_part_removals WHERE (operation_id,domain) IN (
            SELECT operation_id,domain FROM identity_data_part_removals
            WHERE (removed_at AT TIME ZONE 'UTC') + interval '1 year' <= clock_timestamp() AT TIME ZONE 'UTC'
            ORDER BY (removed_at AT TIME ZONE 'UTC') + interval '1 year',operation_id,domain
            LIMIT 100 FOR UPDATE SKIP LOCKED)""")
        rows = await tx.fetch("""SELECT id,body FROM identity_data_requests
            WHERE ((body::jsonb->>'export_expires_at')::timestamptz <= now()
            AND body::jsonb->'_files' <> '[]'::jsonb)
            OR EXISTS (SELECT 1 FROM identity_data_export_parts p
                       WHERE p.operation_id=identity_data_requests.id AND p.expires_at<=now()) ORDER BY id LIMIT 20""")
    # Commit each request before acquiring another account lock.
    for row in rows:
        async with unit_of_work(app.state.pool) as tx:
            body = json.loads(row['body'])
            await tx.fetchrow('SELECT id FROM identity_accounts WHERE id=$1 FOR UPDATE', UUID(body['subject_id']))
            fresh = await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1 FOR UPDATE', row['id'])
            await cleanup(tx, json.loads(fresh))
            await cleanup_parts(tx, row['id'])

    async with unit_of_work(app.state.pool) as tx:
        due = await tx.fetch("""SELECT id FROM identity_data_requests WHERE source_recheck_at<=now()
            ORDER BY source_recheck_at,id LIMIT 20""")
    for row in due:
        operation = row['id']
        try:
            async with unit_of_work(app.state.pool) as tx:
                body = await locked_operation(tx, operation, source_work=True)
                if body['domains'].get('identity', {}).get('state') in {'failed', 'retained'}:
                    await process_source(tx, body)
        except HTTPException as error:
            # Roll back any partial removal before postponing this request.
            logger.warning('data_request.recheck_deferred', extra={'fields': {'status': error.status_code}})
            async with unit_of_work(app.state.pool) as tx:
                await tx.execute("""UPDATE identity_data_requests SET source_recheck_at=now()+interval '5 minutes'
                    WHERE id=$1 AND source_recheck_at<=now()""", operation)

    app.state.evidence_retention_cursor = await sweep(
        app.state.pool, getattr(app.state, 'evidence_retention_cursor', None))


async def relay(app, stop):
    while not stop.is_set():
        await tick(app)
        try:
            await asyncio.wait_for(stop.wait(), timeout=2)
        except TimeoutError:
            pass


async def release_reservations(app, stop):
    while not stop.is_set():
        reservations = getattr(app.state, 'possession_reservations', None)
        if reservations is not None:
            await reservations.recover()
        try:
            await asyncio.wait_for(stop.wait(), timeout=2)
        except TimeoutError:
            pass
