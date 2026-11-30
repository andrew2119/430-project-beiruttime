import asyncio
import json
import os
from pathlib import Path

import httpx
import pytest
from bt_runtime.app import db
from bt_runtime.modules import discover
from bt_events import EventEnvelope, OutboxRelay, enqueue
from bt_bulkheads import DependencyClient


@pytest.mark.asyncio
async def test_relay_fences_fanout_and_recovers_failed_delivery(database_url):
    pool = await db.create_pool(database_url)
    fail = True
    delivered = []

    async def transport(request):
        # Publication must not retain the claiming row locks across HTTP.
        async with pool.acquire() as conn:
            async with conn.transaction():
                await conn.fetch("SELECT id FROM outbox WHERE destination=$1 FOR UPDATE NOWAIT", request.url.host)
        if request.url.host == "bad" and fail:
            return httpx.Response(503)
        delivered.append(request.url.host)
        return httpx.Response(200)

    clients = {
        name: DependencyClient(name, f"http://{name}", transport=httpx.MockTransport(transport))
        for name in ["good", "bad"]
    }
    relay = OutboxRelay(pool, clients, headers=lambda destination: {"Authorization": "Bearer synthetic-contract-proof"})
    event = EventEnvelope(type="foundation.proof.v1", source="identity", subject="proof", request_id="proof", data={})
    try:
        async with db.unit_of_work(pool) as tx:
            await enqueue(tx, event, ["good", "bad"])
        # Separate pollers cannot both claim the same destination row.
        assert sum(await asyncio.gather(relay.tick(), relay.tick())) == 1
        assert delivered == ["good"]
        async with db.unit_of_work(pool) as tx:
            assert await tx.fetchval("SELECT count(*) FROM outbox WHERE delivered_at IS NOT NULL") == 1
            await tx.execute("UPDATE outbox SET available_at=now() WHERE delivered_at IS NULL")
        fail = False
        assert await relay.tick() == 1
        assert delivered == ["good", "bad"]
        async with db.unit_of_work(pool) as tx:
            assert await tx.fetchval("SELECT max(attempts) FROM outbox") == 2
    finally:
        for client in clients.values():
            await client.aclose()
        await pool.close()


@pytest.mark.asyncio
async def test_relay_does_not_claim_another_destinations_earlier_row(database_url):
    pool = await db.create_pool(database_url)
    client = DependencyClient(
        "communications", "http://communications", transport=httpx.MockTransport(lambda request: httpx.Response(200))
    )
    relay = OutboxRelay(pool, {"communications": client}, headers=lambda destination: {}, batch_size=1)
    event = EventEnvelope(
        type="foundation.proof.v1", source="service-operations", subject="proof", request_id="proof", data={}
    )
    try:
        async with db.unit_of_work(pool) as tx:
            await enqueue(tx, event, ["orders"])
            await enqueue(tx, event, ["communications"])
            before = dict(await tx.fetchrow("SELECT * FROM outbox WHERE destination='orders'"))
        assert await relay.tick() == 1
        async with db.unit_of_work(pool) as tx:
            after = dict(await tx.fetchrow("SELECT * FROM outbox WHERE destination='orders'"))
            assert after == before  # No attempts, lease, delivery or backoff changes.
            assert await tx.fetchval("SELECT delivered_at IS NOT NULL FROM outbox WHERE destination='communications'")
        empty = OutboxRelay(pool, {}, headers=lambda destination: {})
        assert await empty.tick() == 0
        async with db.unit_of_work(pool) as tx:
            assert dict(await tx.fetchrow("SELECT * FROM outbox WHERE destination='orders'")) == before
    finally:
        await client.aclose()
        await pool.close()


@pytest.mark.asyncio
async def test_empty_relay_does_not_acquire_database_resources():
    class UnusedPool:
        def acquire(self):
            raise AssertionError("An empty relay must not touch storage")

    relay = OutboxRelay(UnusedPool(), {}, headers=lambda destination: {})
    assert await relay.tick() == 0


@pytest.mark.asyncio
async def test_timeline_relay_retries_original_envelope_until_acknowledged(database_url, monkeypatch):
    modules = Path(os.environ.get("BT_MODULES_PATH", "/app/modules"))
    allocation = next(module for module in discover(modules) if module.id == "L08.allocation")
    outbox_relays = allocation.load("workers.py:outbox_relays")
    monkeypatch.setitem(outbox_relays.__globals__, "delivery_headers",
                        lambda audience: {"Authorization": f"Bearer test-{audience}-session"})
    destination = "communications-order-timeline"
    event = EventEnvelope(type="orders.custody-changed.v1", source="orders",
                          subject="test-order", request_id="test-custody-request",
                          data={"schema_version": "custody.changed.v1", "subject_id": "test-order",
                                "operation_id": "test-custody-operation", "revision": 3})
    sent = []

    async def receive(request):
        assert request.method == "POST"
        assert request.url.path == "/internal/v1/events"
        assert request.headers["Authorization"] == "Bearer test-communications-session"
        assert request.headers["X-Request-ID"] == event.request_id
        sent.append(json.loads(request.content))
        return httpx.Response(403 if len(sent) == 1 else 200)

    pool = await db.create_pool(database_url)
    dependency = DependencyClient("communications", "http://communications", transport=httpx.MockTransport(receive))
    try:
        operational, timeline = outbox_relays(pool, {"catalog": dependency, "communications": dependency})
        async with db.unit_of_work(pool) as tx:
            await enqueue(tx, event, [destination])
        assert await operational.tick() == 0
        assert sent == []
        assert await timeline.tick() == 0
        async with db.unit_of_work(pool) as tx:
            row = await tx.fetchrow(
                "SELECT attempts, delivered_at FROM outbox WHERE event_id=$1 AND destination=$2", event.id, destination,
            )
            assert tuple(row) == (1, None)
            await tx.execute("UPDATE outbox SET available_at=now() WHERE event_id=$1", event.id)
        assert await timeline.tick() == 1
        assert await timeline.tick() == 0
        assert sent == [event.model_dump(mode="json")] * 2
        async with db.unit_of_work(pool) as tx:
            assert await tx.fetchval(
                "SELECT delivered_at IS NOT NULL FROM outbox WHERE event_id=$1 AND destination=$2", event.id, destination,
            )
    finally:
        await dependency.aclose()
        await pool.close()
