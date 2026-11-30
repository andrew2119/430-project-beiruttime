"""Bounded current evidence from the sole Orders journal and custody records."""

import asyncio
import json
from pathlib import Path
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from bt_contracts.orders.journal.evidence_v1 import EvidenceSelection, OperationBinding
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module
from service_app.orders_dependencies import principal
from service_app.custody_receipts import journal_source, retained_receipt
from service_app.custody_receipts import operation as custody_operation, receipt as custody_receipt
from service_app.orders_kernel import decoded, lock_order

from .provenance import verify_money_origins, verify_origins
from .routes import readable

router = APIRouter()

custody_module = Module(
    id='L24.custody', root=Path(__file__).resolve().parents[1] / 'custody',
    routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=(),
)
current_custody_scope = custody_module.load('postgres.py:current_scope')
CustodyContext = custody_module.load('domain.py:Context')
CustodyError = custody_module.load('domain.py:CustodyError')


async def collection_return(tx, order_id, operation_id, revision):
    binding = json.dumps({
        'state': 'returned', 'collection_operation_id': str(operation_id), 'collection_revision': revision,
    })
    matches = await tx.fetch(
        """SELECT result FROM l24_custody_operations WHERE order_id=$1
           AND result::jsonb @> $2::jsonb AND result::jsonb->>'receipt_id'=operation_id
           LIMIT 2""",
        str(order_id), binding,
    )
    return decoded(matches[0]['result']) if len(matches) == 1 else None


async def confirmed_entries(tx, row):
    postings = await tx.fetch('SELECT id,currency,total_minor FROM l13_journal_postings WHERE movement_id=$1', row['id'])
    if len(postings) != 1:
        raise PublicError('journal_evidence_pending', 'One confirmed journal effect is required.', status=409)
    posting = postings[0]
    entries = await tx.fetch('SELECT account,amount_minor FROM l13_journal_entries WHERE group_id=$1 ORDER BY account',
                             posting['id'])
    if (posting['currency'] != 'USD' or posting['total_minor'] != row['amount_minor']
            or len(entries) < 2 or sum(entry['amount_minor'] for entry in entries) != 0):
        raise PublicError('journal_evidence_invalid', 'Balanced USD journal evidence is required.', status=409)
    return [dict(entry) for entry in entries]


@router.get('/v3/orders/{order_id}/operation-evidence')
async def evidence(order_id: UUID, request: Request,
                   operation_id: list[UUID] = Query(min_length=1, max_length=100),
                   expected_revision: int = Query(ge=1), actor=Depends(principal),
                   expected_custody_revision: Annotated[int | None, Query(ge=1)] = None):
    if len(operation_id) != len(set(operation_id)):
        raise PublicError('duplicate_operation', 'Select distinct original operations.', status=422)
    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, order_id)
        readable(actor, order)
        context = CustodyContext(str(actor.actor.subject_id),
                                 str(actor.actor.organization_id) if actor.actor.organization_id else None)
        try:
            facts = await current_custody_scope(
                tx, getattr(request.app.state, 'custody_current_reader', None), context, str(order_id), order,
            )
        except CustodyError as error:
            status = 403 if error.code == 'denied' else 503
            raise PublicError('custody_scope_' + error.code, 'Current custody access is required.', status=status) from None
        except (ConnectionError, TimeoutError):
            raise PublicError('custody_scope_unavailable', 'Current custody access is unavailable.', status=503) from None
        revision = order['revision'] + order.get('financial_revision', 0)
        if revision != expected_revision:
            raise PublicError('stale_revision', 'Reload the current order.', status=409)
        if order['is_demo'] or order['currency'] != 'USD':
            raise PublicError('actual_usd_order_required', 'An actual USD order is required.', status=409)
        rows = await tx.fetch(
            """SELECT m.*,COALESCE(r.operation_id,d.movement_id,j.operation_id) AS refund_binding_id,
                      COALESCE(r.custody_operation_id,d.custody_operation_id,j.custody_operation_id) AS custody_operation_id,
                      COALESCE(r.custody_revision,d.custody_revision,j.custody_revision) AS custody_revision,
                      l.custody_operation_id AS recovered_custody_id,
                      f.custody_operation_id AS fee_custody_id,f.custody_revision AS fee_custody_revision
               FROM l13_money_operations m LEFT JOIN l24_refund_bindings r ON r.operation_id=m.id
               LEFT JOIN l13_dispute_refund_decisions d ON d.movement_id=m.id
               LEFT JOIN l24_journal_refund_receipts j ON j.operation_id=m.id
               LEFT JOIN l24_legacy_release_receipts l ON l.operation_id=m.id
               LEFT JOIN l24_job_fee_receipts f ON f.operation_id=m.id
               WHERE m.order_id=$1 AND m.id=ANY($2::uuid[])""",
            order_id, operation_id,
        )
        if len(rows) != len(operation_id):
            raise PublicError('operation_unknown', 'Select acknowledged original operations.', status=404)
        if await tx.fetchval(
            """SELECT EXISTS(
                   SELECT 1 FROM l13_money_reconciliations_active
                   WHERE order_id=$1 AND operation_id=ANY($2::uuid[])
               )""",
            order_id, operation_id,
        ):
            raise PublicError('money_reconciliation_required', 'A selected operation is under reconciliation.', status=409)
        current = decoded(await tx.fetchval(
            'SELECT body FROM l24_custody_records WHERE order_id=$1', str(order_id),
        ))
        actual = await retained_receipt(tx, order_id, order['watch_id'], current)
        if actual is None:
            raise PublicError('custody_evidence_pending', 'Current actual custody is required.', status=409)
        if current['custodian'] != facts.custodian:
            raise PublicError('custody_evidence_pending', 'Current actual custody is required.', status=409)
        # Current scope authorizes the read. The handoff retains its original source revision.
        fields = ('watch_id', 'watch_revision', 'quote_id', 'quote_revision', 'policy_revision')
        binding_matches = all(
            current.get(field) == getattr(facts, field) for field in fields
        )
        if not binding_matches:
            raise PublicError('stale_custody_revision', 'Reload the current custody record.', status=409)
        if expected_custody_revision is not None and current['revision'] != expected_custody_revision:
            raise PublicError('stale_custody_revision', 'Reload the current custody record.', status=409)
        receipts, journal, custody, operations = [], [], [], []
        for row in sorted(rows, key=lambda value: str(value['id'])):
            if row['state'] != 'confirmed':
                raise PublicError('operation_evidence_pending', 'Confirmed money is required.', status=409)
            binding = decoded(row['request'])
            custody_revision = None
            if row['kind'] == 'refund' and row['refund_binding_id'] is not None:
                custody_revision = row['custody_revision']
                bound = await custody_operation(tx, order_id, row['custody_operation_id'])
            elif row['kind'] == 'failed_authentication':
                bound = await collection_return(tx, order_id, row['id'], row['revision'])
            elif row['kind'] == 'job_fee':
                custody_revision = row['fee_custody_revision']
                bound = await custody_operation(tx, order_id, row['fee_custody_id'])
            elif row.get('recovered_custody_id'):
                bound = await custody_operation(tx, order_id, row['recovered_custody_id'])
            else:
                custody_revision = binding['source_revision']
                bound = await journal_source(tx, order_id, binding['source_id'], custody_revision)
            if bound is None or (custody_revision is not None and bound['revision'] != custody_revision):
                raise PublicError('custody_binding_mismatch', 'The exact actual custody receipt is required.', status=409)
            possession = await custody_receipt(tx, order_id, order['watch_id'], bound)
            if possession is None or possession['revision'] > current['revision']:
                raise PublicError('custody_binding_mismatch', 'The exact actual custody receipt is required.', status=409)
            entries = await confirmed_entries(tx, row)
            base = {'operation_id': str(row['id']), 'order_id': str(order_id), 'amount_minor': row['amount_minor'],
                    'currency': 'USD', 'custody_reference': possession['receipt_id'],
                    'receipt_revision': possession['revision'], 'revision': possession['revision']}
            operations.append(OperationBinding(
                operation_id=row['id'], operation_revision=row['revision'],
                custody_operation_id=possession['receipt_id'], custody_revision=possession['revision'],
            ))
            receipts.append(base | {'kind': row['kind'], 'state': row['state'], 'simulated': True})
            if row['kind'] == 'refund':
                receipts[-1].update(principal_minor=row['amount_minor'], fees_refunded_minor=0)
            journal.append(base | {'effect_count': 1, 'entries': entries, 'simulated': True})
            custody.append(base | {'custodian': possession['custodian'], 'received_at': possession['last_receipt_at'],
                                   'current_receipt_reference': actual['receipt_id'], 'current_revision': current['revision'],
                                   'current_custodian': current['custodian']})
        selection = EvidenceSelection(
            order_id=order_id, order_revision=revision, current_custody_operation_id=actual['receipt_id'],
            current_custody_revision=current['revision'], operations=tuple(operations),
        )
        verifier = getattr(request.app.state, 'operation_provenance_reader', None)
        try:
            async with asyncio.timeout(2):
                verified = await verify_origins(
                    tx, selection, current_operation_id=current.get('operation_id'),
                    current_receipt_revision=actual['revision'],
                )
                if verified and verifier is not None:
                    verified = await verifier(tx, selection)
        except (ConnectionError, TimeoutError, PermissionError):
            verified = False
        if verified is not True:
            raise PublicError('operation_provenance_unverified', 'Verified producer provenance is required.', status=503)
        return JSONResponse({'schema_version': 1, 'connected': True, 'synthetic': False, 'seeded': False, 'simulated': True,
                             'order_revision': revision, 'receipts': receipts, 'journal': journal, 'custody': custody},
                            headers={'Cache-Control': 'no-store'})


@router.get('/v3/orders/{order_id}/refund-evidence/{operation_id}')
async def refund_evidence(order_id: UUID, operation_id: UUID, request: Request,
                          expected_revision: int = Query(ge=1), actor=Depends(principal)):
    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, order_id)
        readable(actor, order)
        revision = order['revision'] + order.get('financial_revision', 0)
        if revision != expected_revision:
            raise PublicError('stale_revision', 'Reload the current order.', status=409)
        if order['is_demo'] or order['currency'] != 'USD':
            raise PublicError('actual_usd_order_required', 'An actual USD order is required.', status=409)
        row = await tx.fetchrow(
            """SELECT m.id,m.state,m.revision,m.amount_minor
               FROM l13_money_operations m LEFT JOIN l24_refund_bindings r ON r.operation_id=m.id
               LEFT JOIN l13_dispute_refund_decisions d ON d.movement_id=m.id
               LEFT JOIN l24_journal_refund_receipts j ON j.operation_id=m.id
               WHERE COALESCE(r.operation_id,d.movement_id,j.operation_id) IS NOT NULL
                 AND m.order_id=$1 AND m.id=$2 AND m.kind='refund'""",
            order_id, operation_id,
        )
        if row is None:
            raise PublicError('operation_unknown', 'Select an acknowledged refund operation.', status=404)
        if row['state'] != 'confirmed':
            raise PublicError('operation_evidence_pending', 'Confirmed money is required.', status=409)
        entries = await confirmed_entries(tx, row)
        clearing = [entry['amount_minor'] for entry in entries if entry['account'] == 'simulated_clearing']
        if clearing != [-row['amount_minor']]:
            raise PublicError('journal_evidence_invalid', 'The principal refund posting is required.', status=409)
        if not await verify_money_origins(tx, order_id, {operation_id: row['revision']}):
            raise PublicError('operation_provenance_unverified', 'Verified producer provenance is required.', status=503)
        return JSONResponse({
            'schema_version': 1, 'connected': True, 'synthetic': False, 'seeded': False, 'simulated': True,
            'order_id': str(order_id), 'order_revision': revision, 'operation_id': str(operation_id),
            'operation_revision': row['revision'], 'kind': 'refund', 'state': 'confirmed', 'currency': 'USD',
            'amount_minor': row['amount_minor'], 'principal_minor': row['amount_minor'], 'fees_refunded_minor': 0,
            'effect_count': 1, 'entries': entries,
        }, headers={'Cache-Control': 'no-store'})
