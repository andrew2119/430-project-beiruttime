"""Deliver only the durable confirmed collection and actual return resolution."""

import asyncio
import os

from bt_bulkheads import DependencyClient, Unavailable
from bt_events import OutboxRelay
from service_app.orders_dependencies import delivery_headers


class TrustReturns(DependencyClient):
    async def request(self, method, path, **options):
        event = options.pop('json')
        data = event['data']
        result = await super().request('POST', '/internal/v1/private-publication-restriction/resolutions',
                                       json=data, **options)
        if not isinstance(result, Unavailable) and result.status_code == 200:
            expected = {'schema_version': 1, 'subject_id': data['subject_id'], 'resolved': True}
            if result.json() == expected:
                return result
        return Unavailable('trust-private-return', 'unconfirmed')


async def relay(app, stop):
    if not os.environ.get('BT_SERVICE_AUTH_PRIVATE_KEY'):
        await stop.wait()
        return
    client = TrustReturns('trust-private-return', os.environ.get('BT_TRUST_URL', 'http://trust:8000'),
                          timeout=0.8, concurrency=2)
    try:
        queue = OutboxRelay(app.state.pool, {'trust-private-return': client},
                            headers=lambda _: delivery_headers('trust'), batch_size=8, concurrency=2)
        while not stop.is_set():
            await queue.tick()
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass
    finally:
        await client.aclose()
