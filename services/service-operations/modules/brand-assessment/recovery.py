"""Bounded durable correction recovery using the original operation reference."""
import asyncio
import json
from datetime import datetime, timedelta, timezone

from bt_contracts.catalog.request_drafts.v2 import SubmissionOperation
from .postgres import Rejected, correction_body

DELIVERY_LIMIT = 5


async def recover(store_for, actor, organization, subject, operation, send, now=None):
    now = now or datetime.now(timezone.utc)
    async with store_for() as store:
        facts = await store.authority(actor, organization, subject, correction_operation=operation)
        row = (await store.db.execute(
            'SELECT body,delivered,attempts,next_at FROM l17_outbox WHERE operation=?',
            (operation,))).fetchone()
        if not row:
            raise Rejected('unknown_operation')
        command = json.loads(row[0])
        if (command['actor_id'], command['organization_id'], command['subject_id'],
                command['operation_id']) != (actor, organization, subject, operation):
            raise Rejected('denied')
        attempts = row[2]
        old_revision = command['request_revision']
        replay_revision = attempts > 0 and facts['request_revision'] == old_revision + 1
        exhausted = attempts >= DELIVERY_LIMIT
        if (row[1] or (exhausted and not replay_revision)
                or (not exhausted and row[3] and row[3] > now.isoformat())):
            return await store._read(actor, organization, subject, facts)
        retained = (await store.db.execute('SELECT body FROM l17_records WHERE subject=?', (subject,))).fetchone()
        record = json.loads(retained[0])
        if (record['state'] != 'correction_pending' or record['claimant'] != actor
                or record['operation_id'] != operation or record['assignment_revision'] != command['assignment_revision']
                or facts['request_state'] != 'submitted' or
                (facts['request_revision'] != old_revision and not replay_revision)
                or store.source_changed(record, {**facts, 'request_revision': old_revision})
                or any(record[key] != facts[key] for key in ('base_id', 'caliber_id', 'option_snapshots'))):
            raise Rejected('stale')
        try:
            body = correction_body(command, record)
        except (KeyError, ValueError):
            raise Rejected('correction_invalid') from None
        if not exhausted:
            await store.db.execute('UPDATE l17_outbox SET attempts=attempts+1,next_at=? WHERE operation=?',
                ((now + timedelta(seconds=30 * (attempts + 1))).isoformat(), operation))
        if attempts + 1 == DELIVERY_LIMIT:
            record.update(next_actor=record['responsible_operator_id'], pending_reason='catalog_unavailable')
            await store.db.execute('UPDATE l17_records SET body=? WHERE subject=?', (json.dumps(record), subject))

    # Catalog checks the original key and fingerprint before its revision fence.
    # Once the revision advances, replay can return the receipt or reject the
    # stale command. It cannot apply another correction at the old revision.
    try:
        raw = await asyncio.wait_for(send(actor, subject, organization, operation, body.model_dump(mode='json')), 1.2)
        if (not isinstance(raw, dict) or raw.get('operation_id') != operation
                or raw.get('watch_id') != command['watch_id']):
            raise ValueError('receipt_conflict')
        receipt = SubmissionOperation.model_validate(raw.get('acknowledgement'))
        request = receipt.request
        configuration = request.configuration
        if (str(receipt.resource_id) != subject or str(request.brand_id) != organization
                or str(request.buyer_id) != facts['buyer_id'] or request.revision != old_revision + 1
                or configuration.base_model != record['base_id'] or configuration.caliber != record['caliber_id']
                or configuration.selections.keys() != body.selections.keys()
                or any((received.option_id, received.option_revision) != (
                    body.selections[key].option_id, body.selections[key].option_revision)
                    for key, received in configuration.selections.items())):
            raise ValueError('receipt_conflict')
    except (TimeoutError, ConnectionError, ValueError):
        pass
    else:
        async with store_for() as store:
            await store.catalog_receipt(operation, subject, old_revision, request.revision)

    async with store_for() as store:
        facts = await store.authority(actor, organization, subject, correction_operation=operation)
        return await store._read(actor, organization, subject, facts)
