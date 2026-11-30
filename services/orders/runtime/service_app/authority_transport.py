"""Bounded service transport for transaction-bound Orders authority."""

import hashlib
import json
import os
from datetime import timedelta

from bt_bulkheads import DependencyClient, Unavailable
from jwt import PyJWTError
from pydantic import AwareDatetime, BaseModel, ConfigDict
from pydantic_core import to_jsonable_python

from .orders_dependencies import delivery_headers


class AssessmentDesignationPending(ConnectionError):
    pass


class Reply(BaseModel):
    model_config = ConfigDict(extra='forbid')

    binding_hash: str
    held_until: AwareDatetime
    result: object


async def transaction_deadline(tx):
    if not tx.is_in_transaction():
        raise ConnectionError('authority_transaction_required')
    # The database enforces the cutoff even if the process stalls after the reply.
    deadline = await tx.fetchval(
        """WITH previous AS MATERIALIZED (
               SELECT NULLIF(current_setting('orders.authority_deadline', true), '')::timestamptz AS deadline
           ), budget AS MATERIALIZED (
               SELECT LEAST(COALESCE(NULLIF(setting::integer, 0), 4000), 4000) AS milliseconds
               FROM pg_settings, previous WHERE name='transaction_timeout' AND previous.deadline IS NULL
           ), applied AS MATERIALIZED (
               SELECT set_config('transaction_timeout', milliseconds || 'ms', true), milliseconds
               FROM budget
           ), armed AS MATERIALIZED (
               SELECT set_config('orders.authority_deadline',
                   (clock_timestamp() + milliseconds * interval '1 millisecond')::text, true)::timestamptz AS deadline
               FROM applied
           )
           SELECT deadline FROM armed
           UNION ALL SELECT deadline FROM previous WHERE deadline > clock_timestamp()"""
    )
    if deadline is None:
        raise ConnectionError('authority_transaction_expired')
    return deadline


class AuthorityTransport:
    def __init__(self):
        self.clients = {}
        self.paths = {}
        for owner in ('catalog', 'service-operations', 'trust', 'payout-recipients', 'identity'):
            prefix = 'BT_' + owner.upper().replace('-', '_')
            path = os.environ.get(prefix + '_ORDERS_AUTHORITY_PATH')
            if path is None:
                continue
            if not path.startswith('/internal/') or any(
                not segment or segment in {'.', '..'} or not all(
                    char.isascii() and (char.isalnum() or char in '-_') for char in segment
                ) for segment in path[1:].split('/')
            ):
                raise ValueError('Invalid Orders authority path')
            self.paths[owner] = path

    async def read(self, tx, destination, method, binding):
        path = self.paths.get(destination)
        if path is None:
            raise ConnectionError('authority_source_unconfigured')
        return await self.request_fence(tx, destination, path, binding, method=method)

    def client(self, destination):
        client = self.clients.get(destination)
        if client is None:
            setting = 'BT_' + destination.upper().replace('-', '_') + '_URL'
            client = self.clients[destination] = DependencyClient(
                destination, os.environ.get(setting, f'http://{destination}:8000'),
                timeout=0.8, concurrency=4,
            )
        return client

    def headers(self, destination):
        try:
            return delivery_headers(destination)
        except (ValueError, RuntimeError, PyJWTError):
            raise ConnectionError('authority_signing_unavailable') from None

    async def request_json(self, destination, method, path, *, binding=None, params=None):
        options = {'json': to_jsonable_python(binding)} if binding is not None else {}
        response = await self.client(destination).request(
            method, path, headers=self.headers(destination), params=params, **options,
        )
        if isinstance(response, Unavailable):
            raise ConnectionError('authority_source_unavailable')
        if response.status_code in (401, 403):
            raise PermissionError('authority_source_denied')
        if response.status_code != 200:
            raise ConnectionError('authority_source_unavailable')
        try:
            return response.json()
        except ValueError:
            raise ConnectionError('authority_source_invalid') from None

    async def request_fence(self, tx, destination, path, binding, *, method=None, receipt=False, required_through=None):
        client = self.client(destination)
        headers = self.headers(destination)
        deadline = await transaction_deadline(tx)
        # Keep the source fence through the database cutoff with a clock-skew margin.
        # A caller with its own deferred commit cutoff can forward that exact instant.
        held_until = required_through if required_through is not None else deadline + timedelta(seconds=1)
        body = {
            'schema_version': 1,
            'binding': to_jsonable_python(binding),
            'hold_until': held_until.isoformat(),
        }
        if method is not None:
            body['method'] = method
        encoded = json.dumps(body, sort_keys=True, separators=(',', ':')).encode()
        if len(encoded) > 32768:
            raise ConnectionError('authority_binding_too_large')
        digest = hashlib.sha256(encoded).hexdigest()
        response = await client.request(
            'POST', path, headers=headers | {'Content-Type': 'application/json'}, content=encoded,
        )
        if isinstance(response, Unavailable):
            raise ConnectionError('authority_source_unavailable')
        if destination=='service-operations' and method=='maintenance_assessment_reservation' and response.status_code!=200:
            if response.status_code==409 and len(response.content)<=128:
                try:
                    reason = json.loads(response.content,object_pairs_hook=tuple)
                except (UnicodeError,ValueError):
                    reason = None
                if reason==(('reason','maintenance_recovery_designation_pending'),):
                    raise AssessmentDesignationPending('maintenance_recovery_designation_pending')
            raise ConnectionError('authority_source_unavailable')
        if response.status_code == 403:
            raise PermissionError('authority_source_denied')
        if response.status_code != 200:
            raise ConnectionError('authority_source_unavailable')
        try:
            reply = Reply.model_validate_json(response.content)
        except ValueError:
            raise ConnectionError('authority_source_invalid') from None
        if reply.binding_hash != digest or reply.held_until < held_until:
            raise ConnectionError('authority_fence_unconfirmed')
        if await tx.fetchval('SELECT clock_timestamp()') >= min(deadline, held_until):
            raise ConnectionError('authority_transaction_expired')
        return reply if receipt else reply.result

    async def close(self):
        for client in self.clients.values():
            await client.aclose()
