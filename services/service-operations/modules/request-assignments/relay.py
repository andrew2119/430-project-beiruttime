"""Delivers each retained assignment to Catalog until Catalog answers, always as the same operation."""
import asyncio
import json
import logging
import os
import time
from uuid import UUID, uuid4

import jwt
from bt_bulkheads import Unavailable
from bt_runtime.app.db import unit_of_work
from .dependencies import clients

logger = logging.getLogger(__name__)
PEOPLE = ('assessor_id', 'approver_id', 'quality_reviewer_id', 'recovery_operator_id')
BINDING = ('request_id', 'request_revision', 'binding_revision', 'watch_id', *PEOPLE)


def decoded(value):
    return json.loads(value) if isinstance(value, str) else value


def command(row):
    """The exact retained command: a retry after a lost answer repeats it unchanged."""
    return {'operation_id': str(row['operation_id']), 'source_revision': row['source_revision'],
            'expected_binding_revision': row['expected_binding_revision'],
            'request_revision': row['request_revision'], 'buyer_id': str(row['buyer_id']),
            'brand_id': str(row['organization_id']), 'watch_id': str(row['watch_id']),
            **{name: str(row[name]) for name in PEOPLE}}


def binding(value, row):
    """Catalog's current binding, accepted only when it names exactly these people for this request."""
    if not isinstance(value, dict) or set(value) != set(BINDING):
        raise ValueError('binding shape')
    if value['request_id'] != str(row['request_id']) or any(value[name] != str(row[name]) for name in PEOPLE):
        raise ValueError('binding subject')
    for name in ('request_revision', 'binding_revision'):
        if type(value[name]) is not int or value[name] < 0:
            raise ValueError('binding revision')
    return value


def headers(app, operation_id):
    key = os.getenv('BT_SERVICE_AUTH_PRIVATE_KEY', '')
    if not key:
        raise RuntimeError('Service signing is not configured')
    now = int(time.time())
    token = jwt.encode({'iss': app.state.settings.auth_issuer, 'sub': 'service-operations', 'aud': 'catalog',
                        'type': 'service', 'iat': now, 'exp': now + 60}, key, algorithm='RS256')
    return {'Authorization': 'Bearer ' + token, 'X-Request-ID': f'l17-assignment-{operation_id}'}


async def deliver(app, row):
    """One attempt. Pending means try again later with the same operation; refused is final."""
    try:
        signed = headers(app, row['operation_id'])
    except (RuntimeError, ValueError, jwt.PyJWTError):
        return 'pending', 'catalog_signing_unavailable', None
    response = await clients(app)['catalog'].request(
        'POST', f"/internal/v2/customization-requests/{row['request_id']}/assignment", headers=signed, json=command(row))
    if isinstance(response, Unavailable) or response.status_code >= 500 or response.status_code in (401, 408, 429):
        # Catalog may have kept the assignment before its answer was lost; the same operation replays it.
        return 'pending', 'catalog_unavailable', None
    try:
        body = response.json()
    except ValueError:
        return 'pending', 'catalog_unavailable', None
    if response.status_code == 200:
        try:
            return 'assigned', None, binding(body, row)
        except (KeyError, TypeError, ValueError):
            return 'pending', 'catalog_unavailable', None
    error = body.get('error') if isinstance(body, dict) else None
    code = error.get('code') if isinstance(error, dict) else None
    return 'refused', code if isinstance(code, str) and 0 < len(code) <= 100 else 'assignment_refused', None


async def settle(app, operation_id: UUID | None = None):
    """Leases due assignments (or the one named) so the route and the worker never send one twice at once."""
    pool, lease = app.state.pool, uuid4()
    async with unit_of_work(pool) as tx:
        rows = await tx.fetch(
            """UPDATE l17_request_assignments SET lease=$1,lease_until=clock_timestamp()+interval '30 seconds',
            attempts=attempts+1
            WHERE operation_id IN (SELECT operation_id FROM l17_request_assignments WHERE state='pending'
              AND (lease_until IS NULL OR lease_until<=clock_timestamp())
              AND (operation_id=$2 OR ($2::uuid IS NULL AND next_attempt_at<=clock_timestamp()))
              ORDER BY next_attempt_at,operation_id LIMIT 5 FOR UPDATE SKIP LOCKED) RETURNING *""",
            lease, operation_id)
    for row in rows:
        state, reason, result = await deliver(app, row)
        async with unit_of_work(pool) as tx:
            await tx.execute(
                """UPDATE l17_request_assignments SET state=$3,reason=$4,result=$5::jsonb,lease=NULL,lease_until=NULL,
                settled_at=CASE WHEN $3='pending' THEN NULL ELSE clock_timestamp() END,
                next_attempt_at=clock_timestamp()+least(attempts,60)*interval '5 seconds'
                WHERE operation_id=$1 AND lease=$2 AND state='pending'""",
                row['operation_id'], lease, state, reason, json.dumps(result) if result is not None else None)
    return len(rows)


async def run(app, stop):
    try:
        while not stop.is_set():
            try:
                await settle(app)
            except Exception:
                logger.exception('customization assignment relay failed')
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except asyncio.TimeoutError:
                pass
    finally:
        for client in getattr(app.state, 'l17_assignment_clients', {}).values():
            await client.aclose()
