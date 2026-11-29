"""One bounded delivery attempt; scheduling belongs to runtime composition."""
import asyncio
import json
from datetime import datetime, timezone
from .service import lock, record_body
from bt_runtime.app.db import unit_of_work


async def reserve(store, now):
    """Reserve one due attempt; a concurrent caller loses the conditional update and reserves nothing."""
    async with store.pool.acquire(timeout=2) as conn:
        due = await conn.fetchrow('''SELECT operation_id,subject_id FROM l17_assessment_outbox
            WHERE NOT delivered AND attempts<5 AND next_at<=$1 ORDER BY created_at,operation_id LIMIT 1''', now)
    if due is None:
        return None
    operation = due['operation_id']
    async with unit_of_work(store.pool) as conn:
        await lock(conn, operation, due['subject_id'])
        row = await conn.fetchrow('''UPDATE l17_assessment_outbox SET attempts=attempts+1,
            next_at=$2 + make_interval(secs => 30 * (attempts + 1))
            WHERE operation_id=$1 AND NOT delivered AND attempts<5 AND next_at<=$2
            RETURNING body,attempts''', operation, now)
        if row is None:
            return None
        command = json.loads(row['body'])
        if row['attempts'] == 5:
            result = await record_body(conn, command['subject_id'])
            result.update(next_actor=result.get('responsible_operator_id') or 'assignment_unavailable', pending_reason='catalog_unavailable')
            retained = json.dumps(result)
            await conn.execute('UPDATE l17_assessment_records SET body=$2::jsonb,updated_at=now() WHERE subject_id=$1',
                               command['subject_id'], retained)
            await conn.execute('UPDATE l17_assessment_receipts SET body=$2::jsonb WHERE operation_id=$1', operation, retained)
    return operation, command


async def deliver_one(store, catalog, now=None):
    now = now or datetime.now(timezone.utc)
    reserved = await reserve(store, now)
    if reserved is None:
        return False
    operation, command = reserved
    try:
        receipt = await asyncio.wait_for(catalog.request_correction({
            'schema_version': 'catalog.request-correction.v1',
            'operation_id': operation, 'request_id': command['subject_id'],
            'request_revision': command['request_revision'], 'watch_id': command['watch_id'],
            'brand_id': command['organization_id'], 'assessor_id': command['actor_id'],
            'assignment_revision': command['assignment_revision'], 'reason': command['reason'],
        }), timeout=1.2)
        matching = (isinstance(receipt, dict) and receipt.get('state') == 'revised'
            and receipt.get('operation_id') == operation and receipt.get('brand_id') == command['organization_id']
            and receipt.get('watch_id') == command['watch_id'] and receipt.get('request_id') == command['subject_id']
            and type(receipt.get('previous_revision')) is int and receipt['previous_revision'] == command['request_revision']
            and type(receipt.get('request_revision')) is int and receipt['request_revision'] == command['request_revision'] + 1)
        if matching:
            await store.catalog_receipt(operation, receipt['request_id'], receipt['previous_revision'], receipt['request_revision'])
            return True
    except (TimeoutError, ConnectionError, ValueError):
        pass
    return False
