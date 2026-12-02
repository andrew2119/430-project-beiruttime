"""Sends Orders' fence acknowledgements to Eligibility, signed as Orders; an unreachable Eligibility is retried."""
import asyncio

from bt_bulkheads import DependencyClient
from bt_events import OutboxRelay
from service_app.orders_dependencies import address, delivery_headers


async def run(app, stop):
    clients = {"eligibility": DependencyClient("eligibility", address("eligibility"), timeout=1.2, concurrency=2)}
    relay = OutboxRelay(app.state.pool, clients, headers=delivery_headers, batch_size=8, concurrency=2)
    try:
        while not stop.is_set():
            await relay.tick()
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass
    finally:
        for client in clients.values():
            await client.aclose()
