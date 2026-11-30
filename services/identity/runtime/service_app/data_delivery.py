"""Private command delivery with a durable five-attempt ceiling."""
import asyncio
import json
from uuid import uuid4

from bt_contracts_core.models import EventEnvelope
from bt_events import OutboxRelay
from starlette.responses import Response


DELIVERY_ALLOWED = """
(r.body::jsonb->>'kind'='delete' OR (
    a.status='active'
    AND coalesce(r.body::jsonb->>'export_expires_at',r.body::jsonb->>'due_at')::timestamptz
        > clock_timestamp()
    AND (r.body::jsonb->>'organization_id' IS NULL OR EXISTS (
        SELECT 1 FROM l02_memberships m JOIN l02_businesses b ON b.id=m.business_id
        JOIN identity_access_grants g ON g.organization_id=b.id AND g.subject_id=m.subject_id
        WHERE m.subject_id=a.id AND b.id=(r.body::jsonb->>'organization_id')::uuid
        AND m.state='active' AND b.state='active' AND g.revoked_at IS NULL
    ))
))
"""


class IdentityCommandClient:
    """Deliver local commands from the durable relay without a network hop."""

    timeout = 3

    def __init__(self, pool, consume_event):
        self.pool = pool
        self.consume_event = consume_event

    async def request(self, method, path, *, json, headers):
        event = EventEnvelope.model_validate(json)
        if (event.source, event.type) != ('identity', 'data-requests.command.v1'):
            return Response(status_code=403)
        async with asyncio.timeout(self.timeout):
            await self.consume_event(self.pool, event)
        return Response(status_code=204)


class DataRequestRelay(OutboxRelay):
    async def _deliver(self, row, lease):
        async with self.slots:
            # A claim can wait behind another delivery. Read committed authority
            # again before admitting this command to the destination.
            async with self.pool.acquire() as tx:
                allowed = await tx.fetchval(f'''SELECT 1 FROM outbox o
                    JOIN identity_data_outbox c ON c.id=o.envelope->'data'->>'command_id'
                    JOIN identity_data_requests r ON r.id=c.operation
                    JOIN identity_accounts a ON a.id=(r.body::jsonb->>'subject_id')::uuid
                    WHERE o.id=$1 AND o.lease_token=$2 AND o.leased_until>clock_timestamp()
                    AND o.delivered_at IS NULL AND {DELIVERY_ALLOWED}''', row['id'], lease)
            try:
                if allowed:
                    await self._send(row)
            except Exception:
                # Client failures use the same retry budget as a missing receipt.
                pass
            # Only an authenticated receipt settles the command. A receipt arriving
            # during delivery clears this lease and fences out the retry update.
            async with self.pool.acquire() as tx:
                await tx.execute("""UPDATE outbox SET available_at=now()+$3*interval '1 second',
                    leased_until=NULL,lease_token=NULL WHERE id=$1 AND lease_token=$2""",
                    row['id'], lease, 2 ** row['attempts'])

    async def _send(self, row):
        payload = row['envelope']
        event = EventEnvelope.model_validate(json.loads(payload) if isinstance(payload, str) else payload)
        destination = row['destination']
        await self.clients[destination].request(
            'POST', '/internal/v1/events', json=event.model_dump(mode='json'),
            headers={**self.headers(destination), 'X-Request-ID': event.request_id})

    async def tick(self):
        if not self.clients:
            return 0
        lease = uuid4()
        async with self.pool.acquire() as tx:
            async with tx.transaction():
                # Recovery uses the same request-first order before inspecting leases.
                operations = await tx.fetch(f'''SELECT r.id FROM identity_data_requests r
                    JOIN identity_accounts a ON a.id=(r.body::jsonb->>'subject_id')::uuid
                    WHERE {DELIVERY_ALLOWED}
                    AND EXISTS (SELECT 1 FROM outbox o
                        JOIN identity_data_outbox c ON c.id=o.envelope->'data'->>'command_id'
                        WHERE c.operation=r.id AND o.delivered_at IS NULL AND o.destination=ANY($2::text[])
                        AND o.envelope->>'type'='data-requests.command.v1' AND o.attempts<5
                        AND o.available_at<=now() AND (o.leased_until IS NULL OR o.leased_until<now()))
                    ORDER BY r.id LIMIT $1 FOR UPDATE OF r SKIP LOCKED''',
                    self.batch_size, list(self.clients))
                if not operations:
                    return 0
                rows = await tx.fetch('''WITH due AS (
                    SELECT o.id FROM outbox o
                    JOIN identity_data_outbox c ON c.id=o.envelope->'data'->>'command_id'
                    WHERE c.operation=ANY($5::text[]) AND o.delivered_at IS NULL AND o.destination=ANY($4::text[])
                    AND o.envelope->>'type'='data-requests.command.v1'
                    AND o.attempts<5 AND o.available_at<=now()
                    AND (o.leased_until IS NULL OR o.leased_until<now())
                    ORDER BY o.available_at,o.id FOR UPDATE OF o SKIP LOCKED LIMIT $1
                ) UPDATE outbox o SET lease_token=$2,leased_until=now()+$3*interval '1 second',
                    attempts=attempts+1 FROM due WHERE o.id=due.id
                    RETURNING o.id,o.destination,o.envelope,o.attempts''',
                    self.batch_size, lease, self.lease_seconds, list(self.clients),
                    [operation['id'] for operation in operations])
                for row in rows:
                    envelope = row['envelope']
                    if isinstance(envelope, str):
                        envelope = json.loads(envelope)
                    command = envelope['data']
                    await tx.execute('UPDATE identity_data_outbox SET attempts=$2 WHERE id=$1',
                                     command['command_id'], row['attempts'])
                    if row['attempts'] == 5:
                        record = await tx.fetchrow('SELECT body FROM identity_data_requests WHERE id=$1',
                                                   command['operation_id'])
                        body = json.loads(record['body'])
                        body.update(next_actor='operator', next_action='retry_domain')
                        body['revision'] += 1
                        await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1',
                                         command['operation_id'], json.dumps(body))
        await asyncio.gather(*(self._deliver(row, lease) for row in rows))
        return len(rows)
