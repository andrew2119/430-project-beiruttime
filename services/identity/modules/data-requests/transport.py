"""Authenticated receipts and bounded transactional command publication."""
import json
import base64
import hashlib
from datetime import datetime, timedelta, timezone

from bt_contracts_core.models import EventEnvelope
from bt_events import consume
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, HTTPException, Request
from service_app.data_ingress import EVENT_PATH

from .policy import DOMAINS, stamp
from .postgres import invoke
from .exports import LIMIT, admit, assemble, identity_export
from .scope import locked_operation
from .store import export_closed, integer, parse
from .live_retention import active_case
from .source import authorize, remove
from .personal_data import redact


async def event_operation(tx, event):
    body = await locked_operation(tx, event.data.get('operation_id'), source_work=True)
    if event.subject != body['subject_id']:
        raise HTTPException(403)
    return body


async def record_delivery_receipt(tx, operation, domain):
    command_id = operation + ':' + domain
    settled = await tx.fetchval("""UPDATE outbox SET delivered_at=now(),
        leased_until=NULL,lease_token=NULL WHERE destination=$1
        AND envelope->>'type'='data-requests.command.v1'
        AND envelope->'data'->>'command_id'=$2 AND delivered_at IS NULL RETURNING id""",
        'data-request:' + domain, command_id)
    if settled:
        await tx.execute('UPDATE identity_data_outbox SET attempts=0 WHERE id=$1', command_id)


def receiver(domain):
    async def receive(tx, event):
        operation = event.data.get('operation_id')
        body = await event_operation(tx, event)
        try:
            receipt_id = event.data.get('receipt_id')
            already_recorded = isinstance(receipt_id, str) and await tx.fetchval(
                'SELECT 1 FROM identity_data_inbox WHERE id=$1', receipt_id)
            if not already_recorded and (export_closed(body, datetime.now(timezone.utc))
                    or (event.data.get('state') == 'exported' and not body['export_expires_at']
                        and not await tx.fetchval('''SELECT 1 FROM identity_data_export_parts
                            WHERE operation_id=$1 AND domain=$2 AND expires_at>clock_timestamp()''', operation, domain))):
                raise HTTPException(409)
            if not already_recorded and event.data.get('state') == 'failed':
                # A fresh failure can follow a settled retention receipt. Keep the
                # original event and attempt budget, including any in-flight lease.
                attempts = await tx.fetchval("""UPDATE outbox SET delivered_at=NULL
                    WHERE destination=$1 AND envelope->>'type'='data-requests.command.v1'
                    AND envelope->'data'->>'command_id'=$2 AND delivered_at IS NOT NULL
                    RETURNING attempts""", 'data-request:' + domain, operation + ':' + domain)
                if attempts is not None:
                    await tx.execute('UPDATE identity_data_outbox SET attempts=$2 WHERE id=$1',
                                     operation + ':' + domain, attempts)
            elif not already_recorded:
                await record_delivery_receipt(tx, operation, domain)
            await invoke(tx, 'acknowledge', [operation, body['actor_id'], body['subject_id'],
                         body['organization_id'], domain, event.data, datetime.now(timezone.utc)],
                         operator=body['responsible_operator_id'], source_work=body['kind'] == 'delete')
            fresh = await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation)
            await assemble(tx, json.loads(fresh))
        except ValueError:
            raise HTTPException(409) from None
    return receive


async def source_command(tx, event):
    command = event.data
    operation = command.get('operation_id')
    body = await event_operation(tx, event)
    expected = dict(command_id=operation + ':identity', operation_id=operation, domain='identity',
                    actor_id=body['actor_id'], subject_id=body['subject_id'],
                    organization_id=body['organization_id'], kind=body['kind'],
                    expected_revision=1, policy_revision='D31.v1')
    if command != expected:
        raise HTTPException(409)
    await process_source(tx, body)


async def process_source(tx, body, *, case_closed_at=None):
    operation = body['operation_id']
    command_id = operation + ':identity'
    if body.get('_identity_removal') == 'settled':
        await tx.execute('UPDATE identity_data_requests SET source_recheck_at=NULL WHERE id=$1', operation)
        return
    previous = body['domains'].get('identity')
    if previous and previous['state'] in {'exported', 'deleted', 'redacted'}:
        return
    now = datetime.now(timezone.utc)
    state = 'failed'
    reasons = []
    next_review = None
    closed = None
    removal_settled = False
    if body['kind'] == 'delete':
        if body['organization_id'] is None and await active_case(tx, body['subject_id']):
            state = 'retained'
            reasons = ['active_case']
            next_review = stamp(now + timedelta(hours=24))
        elif body['organization_id'] is not None and await tx.fetchval(
            """SELECT id FROM l02_memberships WHERE subject_id=$1::text::uuid
                AND business_id=$2::text::uuid FOR SHARE""", body['subject_id'], body['organization_id'],
        ):
            # Membership authority and its audit history remain with the source.
            removal_settled = await remove(tx, operation, body['subject_id'])
            if removal_settled:
                await tx.execute("""UPDATE identity_data_requests
                    SET body=jsonb_set(body::jsonb,'{_identity_removal}','"settled"')::text
                    WHERE id=$1""", operation)
            state = 'retained'
            reasons = ['audit']
            next_review = stamp(now + timedelta(hours=24))
        elif case_closed_at is not None or (previous and previous['reasons']):
            # Record closure and advance the deadline before any removal is considered.
            closed = stamp(case_closed_at or now)
        elif await remove(tx, operation, body['subject_id']):
            if body['organization_id'] is None:
                await redact(tx, body['subject_id'])
                state = 'redacted'
            else:
                state = 'deleted'
        await tx.execute("""UPDATE identity_data_requests SET source_recheck_at=
            CASE WHEN $2 THEN NULL ELSE now()+interval '5 minutes' END WHERE id=$1""",
            operation, removal_settled or state in {'deleted', 'redacted'})
    if body['kind'] == 'export':
        if body['export_expires_at'] is not None or now >= parse(body['due_at']):
            raise HTTPException(409)
        content = await identity_export(tx, body['subject_id'], body['organization_id'])
        await admit(tx, operation, 'identity', content, 1)
        state = 'exported'
    if (previous and previous['state'] == state and previous['reasons'] == reasons and closed is None
            and (next_review is None or parse(previous['next_review_at']) > now)):
        return
    revision = integer(previous['source_revision'] + 1 if previous else 1, 1)
    receipt_id = hashlib.sha256((command_id + ':receipt:' + str(revision)).encode()).hexdigest()
    receipt = dict(receipt_id=receipt_id, domain='identity', operation_id=operation,
                   expected_revision=1, source_revision=revision, facts_revision=revision,
                   policy_revision='D31.v1', state=state, reasons=reasons, next_review_at=next_review,
                   obligations_closed_at=closed)
    await record_delivery_receipt(tx, operation, 'identity')
    await invoke(tx, 'acknowledge', [operation, body['actor_id'], body['subject_id'],
                 body['organization_id'], 'identity', receipt, now], operator=body['responsible_operator_id'], source_work=body['kind'] == 'delete')
    fresh = await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation)
    await assemble(tx, json.loads(fresh))


def export_part(domain):
    async def receive(tx, event):
        data = event.data
        operation = data.get('operation_id')
        body = await event_operation(tx, event)
        if body['kind'] != 'export' or body['export_expires_at'] is not None:
            raise HTTPException(409)
        try:
            encoded = data['content_base64']
            if not isinstance(encoded, str) or len(encoded) > 4 * ((LIMIT + 2) // 3):
                raise ValueError
            content = base64.b64decode(encoded, validate=True)
        except (KeyError, ValueError, TypeError):
            raise HTTPException(409) from None
        if data.get('sha256') != hashlib.sha256(content).hexdigest():
            raise HTTPException(409)
        await admit(tx, operation, domain, content, data.get('expected_revision'))
        await assemble(tx, body)
    return receive


handlers = {'data-requests.' + domain + '.receipt.v1': (domain, receiver(domain)) for domain in DOMAINS if domain != 'identity'}
handlers.update({'data-requests.' + domain + '.export-part.v1': (domain, export_part(domain)) for domain in DOMAINS if domain != 'identity'})
handlers['data-requests.command.v1'] = ('identity', source_command)

async def retention_decision(tx, event):
    body = await locked_operation(tx, event.data.get('operation_id'), source_work=True,
                                  retention_release=event.data.get('decision') == 'remove')
    if event.subject != body['subject_id']:
        raise HTTPException(403)
    await authorize(tx, event)
    if body['kind'] == 'delete':
        await process_source(tx, body)


handlers['data-requests.identity.retention.v1'] = ('identity', retention_decision)
router = APIRouter()
CONSUMER = 'identity-data-requests'


@router.post(EVENT_PATH)
async def receive_event(event: EventEnvelope, request: Request):
    producer = getattr(request.state, 'data_request_producer', None)
    if producer is None:
        raise HTTPException(401)
    registration = handlers.get(event.type)
    if not registration or registration[0] != producer or event.source != producer:
        raise HTTPException(403)

    return {'accepted': await consume_event(request.app.state.pool, event)}


async def consume_event(pool, event):
    registration = handlers[event.type]
    payload = [event.source, event.type, event.subject, event.data]
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).digest()

    async def handle(tx, event):
        await registration[1](tx, event)
        await tx.execute('INSERT INTO identity_data_event_digests(event_id,digest) VALUES($1,$2)',
                         event.id, digest)

    async with unit_of_work(pool) as tx:
        accepted = await consume(tx, CONSUMER, event, handle)
        if not accepted:
            previous = await tx.fetchval('SELECT digest FROM identity_data_event_digests WHERE event_id=$1', event.id)
            if previous != digest:
                raise HTTPException(409)
    return accepted
