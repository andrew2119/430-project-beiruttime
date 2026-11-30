"""Schedules device alerts for notices Inbox has already committed; BrowserPush admits, sends and records each one.

Each notice, device and binding revision is one delivery with a stable key and at most three attempts,
counted durably by the service. Waits between attempts live only in this process: after a restart a
waiting delivery may try once sooner, never more than its three times.
"""
import asyncio
import os
import time
from datetime import datetime, timezone
import asyncpg
from .mount import ALERT_KINDS, ALERT_WINDOW, Admission, sender, service
from .postgres import CURRENT_POOL
from .service import Denied, Pending

DUE = '''SELECT n.id::text AS notice, d.id AS device, d.actor, d.session, d.revision
    FROM l07_notices n JOIN l20_push_devices d ON d.actor=n.recipient_id::text AND d.active=1
    LEFT JOIN l20_push_deliveries x ON x.notice=n.id::text AND x.device=d.id AND x.revision=d.revision
    WHERE n.kind=ANY($1::text[]) AND n.cleared_at IS NULL AND n.received_at>now()-$2::interval
    AND (x.notice IS NULL OR (x.state<>'sent' AND x.attempts<3))
    ORDER BY n.received_at,n.id,d.id LIMIT 32'''
# Seconds to wait after the first and the second uncertain answer.
BACKOFF = (15, 60)


class Schedule:
    def __init__(self, push, clock=time.monotonic):
        self.push, self.clock = push, clock
        self.waiting, self.tries = {}, {}

    async def once(self, app, now=None):
        """One pass over due deliveries; returns each attempted key with its outcome."""
        pool = app.state.pool
        CURRENT_POOL.set(pool)
        tick = self.clock()
        for key, until in list(self.waiting.items()):
            if until <= tick - ALERT_WINDOW.total_seconds():
                self.waiting.pop(key, None)
                self.tries.pop(key, None)
        async with pool.acquire() as tx:
            rows = await tx.fetch(DUE, list(ALERT_KINDS), ALERT_WINDOW)
        outcomes = []
        for row in rows:
            key = (row['notice'], row['device'], row['revision'])
            if self.waiting.get(key, 0) > tick:
                continue
            credential = Admission(app.state.identity, row['actor'], row['session'])
            try:
                state = await self.push.dispatch(credential, row['notice'], row['device'], now or datetime.now(timezone.utc))
            except Denied:
                # Access ended, the notice was cleared or the binding moved on: never this delivery again.
                state = 'refused'
                self.waiting[key] = tick + ALERT_WINDOW.total_seconds()
            except (Pending, ValueError):
                state = 'pending'
            if state in {'pending', 'failed'}:
                tries = self.tries[key] = self.tries.get(key, 0) + 1
                self.waiting[key] = tick + BACKOFF[min(tries, len(BACKOFF)) - 1]
            outcomes.append((key, state))
        return outcomes


async def deliver(app, stop):
    # Without the sending key pair, or the service key Identity admits, delivery stays off.
    if sender is None or not os.environ.get('BT_SERVICE_AUTH_PRIVATE_KEY'):
        await stop.wait()
        return
    schedule = Schedule(service)
    while not stop.is_set():
        try:
            await schedule.once(app)
        except (asyncpg.PostgresError, asyncpg.InterfaceError, OSError):
            # The next pass reads the same durable rows again.
            pass
        try:
            await asyncio.wait_for(stop.wait(), timeout=2)
        except TimeoutError:
            pass
