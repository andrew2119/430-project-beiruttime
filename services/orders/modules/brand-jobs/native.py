"""Durable job authorization through canonical Orders locks and retained scope."""

import asyncio
import json
from dataclasses import asdict, replace
from datetime import datetime, timedelta, timezone
from functools import partial
from pathlib import Path
from uuid import UUID, uuid4

from bt_contracts.orders.allocation.guarded_v3 import JobBinding
from bt_contracts.orders.brand_jobs.contract import Command, Scope
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module
from service_app.orders_kernel import decoded, lock_order, lock_watch
from service_app.outside_watch import confirm_order

from .service import Coordinator, authorize_once, validate

financial_readiness = Module(id='L13.journal', root=Path(__file__).resolve().parents[1] / 'journal',
                             routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=()).load('movements.py:financial_readiness')


SOURCE_TIMEOUT_SECONDS = 2
GRANT_TIMEOUT_SECONDS = 1
RECOVERY_SCOPE_TIMEOUT_SECONDS = 1


class UnknownOperation(Exception):
    """No job or recovery is recorded for the selected operation."""


class GrantConsumptionPending(Exception):
    """The execution grant consumption could not be confirmed."""


def require_recovery_scope(source, command, order_id):
    if source is None:
        raise ConnectionError('job_sources_unavailable')
    if (getattr(source, 'authority_current', None) is not True or source.order_id != str(order_id)
            or (source.buyer_id, source.watch_id, source.organization_id)
            != (command.subject_id, command.watch_id, command.organization_id)):
        raise PermissionError('job_scope_denied')


class CurrentProviders:
    """The source reader obtains current permission and domain facts under the fence."""

    def __init__(self, pool, source_reader):
        self.pool = pool
        self.source_reader = source_reader

    async def recovery_operator(self, tx, order_id):
        operator = await tx.fetchval(
            'SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR UPDATE',
            order_id,
        )
        if operator is None:
            raise ConnectionError('job_recovery_unavailable')
        return operator

    async def stale(self, tx, command, order_id):
        operator_id = await self.recovery_operator(tx, order_id)
        operator = str(operator_id)
        opened_at = datetime.now(timezone.utc)
        review_at = (opened_at + timedelta(hours=24)).isoformat()
        action = 'refresh_current_job_scope'
        receipt = Coordinator.result(command, 'stale', 'revision') | {
            'code': 'stale_revision', 'next_actor': operator, 'next_action': action, 'next_review_at': review_at,
            'recovery': {'operator_id': operator, 'escalation_actor_id': operator, 'next_action': action,
                         'opened_at': opened_at.isoformat(), 'next_review_at': review_at,
                         'escalate_at': (opened_at + timedelta(hours=48)).isoformat()},
        }

        await tx.execute(
            'INSERT INTO l21_brand_job_recovery(operation_id,command,order_id,operator_id,pending_reason) '
            'VALUES($1,$2::jsonb,$3,$4,$5) ON CONFLICT(operation_id) DO NOTHING',
            command.operation_id, json.dumps(asdict(command)), order_id, operator_id, 'revision',
        )
        await tx.execute(
            'INSERT INTO l21_brand_job_stale_receipts(operation_id,receipt) VALUES($1,$2::jsonb)',
            command.operation_id, json.dumps(receipt),
        )
        return receipt

    async def held(self, tx, command, order_id, reason=None, *, create=True):
        operator = await self.recovery_operator(tx, order_id)
        if create:
            await tx.execute('INSERT INTO l21_brand_job_recovery(operation_id,command,order_id,operator_id,pending_reason) VALUES($1,$2::jsonb,$3,$4,$5) '
                             'ON CONFLICT(operation_id) DO NOTHING', command.operation_id, json.dumps(asdict(command)),
                             order_id, operator, reason)
        row = await tx.fetchrow('SELECT * FROM l21_brand_job_recovery WHERE operation_id=$1', command.operation_id)
        if row is None:
            raise UnknownOperation('job_operation_unknown')
        if row['order_id'] != order_id or Command(**decoded(row['command'])) != command:
            raise ValueError('operation_conflict')
        return Coordinator.result(command, 'pending', row['pending_reason']) | {
            'next_actor': str(operator), 'next_action': row['next_action'],
            'next_review_at': row['next_review_at'].isoformat(),
            'recovery': {'operator_id': str(operator), 'escalation_actor_id': str(operator),
                         'next_action': row['next_action'], 'opened_at': row['opened_at'].isoformat(),
                         'next_review_at': row['next_review_at'].isoformat(), 'escalate_at': row['escalate_at'].isoformat()}}

    async def resolve(self, command, *, create, request_id, recovery_actor=None):
        if self.source_reader is None:
            raise ConnectionError('job_sources_unavailable')
        async with asyncio.timeout(4):
            async with unit_of_work(self.pool) as tx:
                submitted = asdict(command)
                await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                                 'brand-job:' + command.operation_id)
                prior = await tx.fetchrow(
                    'SELECT o.command,o.receipt,j.order_id FROM l21_brand_job_operations o '
                    'JOIN l21_brand_jobs j ON j.id=o.job_id WHERE o.operation_id=$1', command.operation_id,
                )
                recovery = await tx.fetchrow(
                    'SELECT r.command,r.order_id,s.receipt AS stale_receipt FROM l21_brand_job_recovery r '
                    'LEFT JOIN l21_brand_job_stale_receipts s USING (operation_id) '
                    'WHERE r.operation_id=$1', command.operation_id,
                )
                stale_receipt = recovery.get('stale_receipt') if recovery is not None else None
                if not create and prior is None and recovery is None:
                    raise UnknownOperation('job_operation_unknown')
                original = prior or recovery
                if original is not None:
                    stored = decoded(original['command'])
                    if (stored['actor_id'], stored['organization_id']) != (command.actor_id, command.organization_id):
                        raise UnknownOperation('job_operation_unknown')
                    # Check current access to the original record before disclosing a conflict.
                    command = Command(**stored)
                binding = asdict(command)
                changed = submitted != binding
                watch_id = UUID(command.watch_id)
                # Resolve the candidate without locking the watch, then take the same
                # order-before-watch locks as commitment reads and expiry.
                order_id = original['order_id'] if original else await tx.fetchval(
                    '''SELECT o.id FROM l08_watches w JOIN l08_orders o ON o.id=w.source_id
                       WHERE w.id=$1 AND o.watch_id=w.id AND o.buyer_id=$2 AND o.organization_id=$3''',
                    watch_id, UUID(command.subject_id), UUID(command.organization_id),
                )
                if order_id is None:
                    raise UnknownOperation('job_operation_unknown')
                try:
                    order = await lock_order(tx, order_id)
                    watch = await lock_watch(tx, watch_id)
                except PublicError as error:
                    if error.code in {'watch_unknown', 'order_unknown'}:
                        raise UnknownOperation('job_operation_unknown') from None
                    raise
                if not original and watch['source_id'] != order_id:
                    raise UnknownOperation('job_operation_unknown')
                if recovery_actor is not None:
                    if original is None:
                        raise UnknownOperation('job_operation_unknown')
                    if recovery is not None and decoded(recovery['command'])['organization_id'] != command.organization_id:
                        raise PermissionError('job_scope_denied')
                    assigned = await tx.fetchval(
                        'SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR UPDATE',
                        order_id,
                    )
                    if assigned != recovery_actor:
                        if changed:
                            raise UnknownOperation('job_operation_unknown')
                        raise PermissionError('job_recovery_assignment_changed')
                    operator_scope = getattr(self.source_reader, 'operator_recovery_scope', None)
                    if operator_scope is None:
                        raise ConnectionError('job_recovery_scope_unavailable')
                allocated = await tx.fetchval('SELECT binding FROM l13_job_bindings WHERE order_id=$1', order_id)
                if allocated is None:
                    raise UnknownOperation('job_operation_unknown')
                allocation = JobBinding.model_validate(decoded(allocated))
                if (str(allocation.watch_id), str(allocation.quote_id), str(allocation.organization_id),
                        allocation.quote_revision, allocation.policy_revision, str(allocation.buyer_id)) != (
                        command.watch_id, command.quote_id, command.organization_id,
                        command.quote_revision, command.policy_revision, command.subject_id):
                    raise UnknownOperation('job_operation_unknown')
                if command.kind == 'repair' and (
                    allocation.order_kind != 'service_job'
                    or (command.service_acceptance_id, command.expected_revision)
                    != (str(allocation.source_id), allocation.source_revision)
                    or command.service_total_minor != allocation.total_minor
                ):
                    raise UnknownOperation('job_operation_unknown')
                recovery_scope = getattr(self.source_reader, 'recovery_scope', None)
                try:
                    async with tx.transaction(), asyncio.timeout(SOURCE_TIMEOUT_SECONDS):
                        if recovery_actor is not None:
                            source = await operator_scope(tx, command, order, allocation, recovery_actor)
                        elif (prior or stale_receipt is not None or not create or changed) and recovery_scope is not None:
                            source = await recovery_scope(tx, command, order, allocation)
                        else:
                            source = await self.source_reader(tx, command, order)
                except PermissionError:
                    if original is None or changed:
                        raise UnknownOperation('job_operation_unknown') from None
                    raise
                except (TimeoutError, ConnectionError):
                    if not create or prior or stale_receipt is not None or recovery_actor is not None or recovery_scope is None:
                        raise
                    # Recheck permission independently after rolling back the failed read.
                    try:
                        async with tx.transaction(), asyncio.timeout(RECOVERY_SCOPE_TIMEOUT_SECONDS):
                            access = await recovery_scope(tx, command, order, allocation)
                            require_recovery_scope(access, command, order_id)
                    except PermissionError:
                        if original is None or changed:
                            raise UnknownOperation('job_operation_unknown') from None
                        raise
                    if changed:
                        raise ValueError('operation_conflict')
                    return await self.held(tx, command, order_id, 'reconcile')
                try:
                    require_recovery_scope(source, command, order_id)
                except PermissionError:
                    if original is None or changed:
                        raise UnknownOperation('job_operation_unknown') from None
                    raise
                if changed:
                    raise ValueError('operation_conflict')
                if prior:
                    receipt = decoded(prior['receipt'])
                    if (source.assignee_qualified is not True or source.assignee_id != receipt['assignee_id']
                            or source.source_revision != receipt['source_revision']):
                        pending = await self.held(tx, command, order_id, 'assignment_changed')
                        return pending | {'pending_reason': 'assignment_changed'}
                    # A receipt lookup never consumes or requires a fresh execution grant.
                    return receipt
                if stale_receipt is not None:
                    return decoded(stale_receipt)
                if not create:
                    return await self.held(tx, command, order_id, create=False)
                # Pending recovery can create a job only while its order owns the watch.
                if watch['source_id'] != order_id:
                    raise UnknownOperation('job_operation_unknown')
                if not isinstance(source, Scope):
                    raise ConnectionError('job_sources_unavailable')
                if command.kind == 'customization':
                    if (command.execution_grant_id is None
                            or command.execution_grant_id == str(allocation.grant_id)):
                        raise PermissionError('distinct_execution_grant_required')
                    if (type(source.execution_grant_revision) is not int
                            or (source.execution_grant_id, source.execution_grant_revision)
                            != (command.execution_grant_id, command.execution_grant_revision)):
                        return await self.held(tx, command, order_id, 'execution_grant')
                kind = 'service_job' if command.kind == 'repair' else 'customization_job'
                if order['order_kind'] != kind:
                    raise PermissionError('job_order_kind_changed')
                if (str(order['id']) != source.order_id or str(order['watch_id']) != command.watch_id
                        or str(order['buyer_id']) != command.subject_id or str(order['quote_id']) != command.quote_id
                        or str(order['organization_id']) != command.organization_id
                        or order['total_minor'] != source.total_minor):
                    raise PermissionError('job_order_binding_changed')
                money = await financial_readiness(tx, order_id)
                payment = await tx.fetchval('SELECT attempt_id FROM l13_journal_groups WHERE order_id=$1', order_id)
                paid = money['state'] == 'paid_held' and payment is not None
                if paid and command.kind == 'repair' and (
                    source.payment_operation_id not in (None, str(payment))
                    or source.payment_revision not in (None, money['revision'])
                ):
                    raise PermissionError('job_payment_binding_changed')
                source = replace(source, paid_held=paid, payment_operation_id=str(payment) if payment else None,
                                 payment_revision=money['revision'])
                reason = validate(command, source)
                if reason == 'current_scope_unavailable':
                    raise ConnectionError('job_sources_unavailable')
                if reason == 'revision':
                    return await self.stale(tx, command, order_id)
                if reason:
                    if reason in {'scope', 'economics'}:
                        raise PermissionError('job_scope_denied')
                    return await self.held(tx, command, order_id, reason if paid else 'payment_reconciliation')
                quote = await tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1', order_id)
                if not quote or quote['quote_revision'] != command.quote_revision:
                    raise PermissionError('job_quote_binding_changed')
                if decoded(quote['snapshot']).get('seller_commission_minor') != source.business_fee_minor:
                    raise PermissionError('job_fee_binding_changed')
                job = await tx.fetchrow('SELECT * FROM l21_brand_jobs WHERE order_id=$1', order_id)
                if job:
                    original = asdict(Command(**decoded(job['binding'])))
                    if any(value != original[key] for key, value in binding.items() if key != 'operation_id'):
                        raise PermissionError('job_scope_conflict')
                    if job['assignee_id'] != source.assignee_id or job['source_revision'] != source.source_revision:
                        return await self.held(tx, command, order_id, 'assignment_changed')

                if watch.get('sale_mode') == 'owned_job':
                    await confirm_order(tx, order)
                effect = partial(self.authorize_once, tx=tx, order_id=order_id,
                                 allocation=allocation, job=job, request_id=request_id)
                try:
                    receipt = await authorize_once(effect, command, source)
                except GrantConsumptionPending as error:
                    return await self.held(tx, command, order_id, str(error))
                if receipt is None:
                    raise ConnectionError('job_receipt_unavailable')
                return receipt

    async def authorize_once(self, command, scope, *, tx, order_id, allocation, job, request_id):
        """Bind the job and receipt under the Orders locks held by resolve."""
        binding = asdict(command)
        if job is None:
            if command.kind == 'customization':
                consume = getattr(self.source_reader, 'consume', None)
                try:
                    async with tx.transaction(), asyncio.timeout(GRANT_TIMEOUT_SECONDS):
                        if consume is None or await consume(tx, command, scope, allocation) is not True:
                            raise ConnectionError('job_grant_consumption_unavailable')
                except TimeoutError:
                    raise GrantConsumptionPending('grant_consumption_timeout') from None
                except ConnectionError:
                    raise GrantConsumptionPending('grant_consumption_unavailable') from None
            job_id = uuid4()
            await tx.execute(
                'INSERT INTO l21_brand_jobs(id,order_id,watch_id,quote_id,quote_revision,assignee_id,source_revision,binding) '
                'VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)',
                job_id, order_id, UUID(command.watch_id), UUID(command.quote_id), command.quote_revision,
                scope.assignee_id, scope.source_revision, json.dumps(binding),
            )
        else:
            job_id = job['id']
        receipt = Coordinator.result(command, 'authorized') | {
            'job_id': str(job_id), 'order_id': str(order_id), 'assignee_id': scope.assignee_id, 'binding': binding,
            'payment_operation_id': scope.payment_operation_id, 'payment_revision': scope.payment_revision,
            'source_revision': scope.source_revision, 'permitted_start_state': 'requires_current_start_check',
        }
        await tx.execute(
            'INSERT INTO l21_brand_job_operations(operation_id,command,job_id,receipt) VALUES($1,$2::jsonb,$3,$4::jsonb)',
            command.operation_id, json.dumps(binding), job_id, json.dumps(receipt),
        )
        if job is None:
            await enqueue(tx, EventEnvelope(type='orders.job-authorized.v1', source='orders', subject=str(order_id),
                          request_id=request_id, data={'operation_id': command.operation_id, 'job_id': str(job_id)}),
                          ['communications-order-timeline'])
        return receipt
