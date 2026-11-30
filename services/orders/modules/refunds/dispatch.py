"""Deliver durable refund reservations through the signed local simulator."""

import asyncio
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from pydantic import ValidationError

from bt_contracts.orders.journal.v3 import Movement, MovementCallback
from bt_contracts.orders.payments.signatures import sign
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module

from service_app.orders_kernel import decoded, lock_order


money_journal = Module(
    id='L13.journal', root=Path(__file__).resolve().parents[1] / 'journal',
    routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=(),
)
settle = money_journal.load('movements.py:settle')
mark_reconciliation = money_journal.load('movements.py:mark_reconciliation')


REVIEW_AFTER_ATTEMPTS = 3


async def deliver(pool, movement, previous_sequence, *, reader=None):
    event_key = f'orders/simulated-refund/{movement.operation_id}'
    if previous_sequence:
        event_key += f'/{previous_sequence + 1}'
    event_id = uuid5(NAMESPACE_URL, event_key)
    async with unit_of_work(pool) as tx:
        # Serialize with the signed receiver before acquiring the order fence.
        locked = await tx.fetchval(
            'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))', 'l13-money-event:' + str(event_id),
        )
        if not locked:
            return
        await lock_order(tx, movement.order_id)
        row = await tx.fetchrow(
            """SELECT m.*,COALESCE(d.attempts,0) AS attempts,d.review_event_id FROM l13_money_operations m
               LEFT JOIN l24_refund_delivery d ON d.operation_id=m.id
               WHERE m.id=$1 AND m.state='pending' AND m.sequence=$2
                 AND (d.operation_id IS NULL OR d.next_attempt_at<=clock_timestamp())""",
            movement.operation_id, previous_sequence,
        )
        if row is None:
            return
        try:
            async with tx.transaction(), asyncio.timeout(2):
                callback = MovementCallback(event_id=event_id, request=movement, outcome='confirmed',
                                            sequence=previous_sequence + 1)
                raw = callback.model_dump_json().encode()
                options = {'reader': reader} if reader is not None else {}
                await settle(tx, raw, sign(raw), str(movement.operation_id), **options)
            return
        except (TimeoutError, ConnectionError, PublicError, ValidationError):
            # Roll back the attempted settlement before recording delivery progress.
            pass
        attempts = min(row['attempts'] + 1, REVIEW_AFTER_ATTEMPTS)
        review_id = row['review_event_id']
        if attempts == REVIEW_AFTER_ATTEMPTS and review_id is None:
            review_id = uuid5(NAMESPACE_URL, f'orders/refund-delivery-review/{movement.operation_id}')
            await mark_reconciliation(tx, row, review_id, str(movement.operation_id))
        await tx.execute(
            """INSERT INTO l24_refund_delivery(operation_id,attempts,next_attempt_at,review_event_id)
               VALUES($1,$2,clock_timestamp()+CASE WHEN $3::uuid IS NULL THEN interval '5 seconds' ELSE interval '5 minutes' END,$3)
               ON CONFLICT(operation_id) DO UPDATE SET attempts=excluded.attempts,
                 next_attempt_at=excluded.next_attempt_at,review_event_id=excluded.review_event_id""",
            movement.operation_id, attempts, review_id,
        )


async def dispatch(pool, *, reader=None):
    rows = await pool.fetch(
        """SELECT m.request,m.sequence FROM l13_money_operations m
           LEFT JOIN l24_refund_bindings b ON b.operation_id=m.id
           LEFT JOIN l13_dispute_refund_decisions h ON h.movement_id=m.id
           LEFT JOIN l24_d24_decisions c ON c.movement_id=m.id
           LEFT JOIN l24_refund_delivery d ON d.operation_id=m.id
           WHERE m.kind='refund' AND m.state='pending'
             AND (b.operation_id IS NOT NULL OR h.movement_id IS NOT NULL OR c.movement_id IS NOT NULL)
             AND (d.operation_id IS NULL OR d.next_attempt_at<=clock_timestamp())
           ORDER BY COALESCE(d.next_attempt_at,m.created_at),m.id LIMIT 25""",
    )
    for row in rows:
        try:
            async with asyncio.timeout(4):
                options = {'reader': reader} if reader is not None else {}
                await deliver(pool, Movement.model_validate(decoded(row['request'])), row['sequence'], **options)
        except TimeoutError:
            continue


async def run(app, stop):
    while not stop.is_set():
        await dispatch(app.state.pool, reader=getattr(app.state, 'money_policy_reader', None))
        try:
            await asyncio.wait_for(stop.wait(), timeout=1)
        except TimeoutError:
            pass
