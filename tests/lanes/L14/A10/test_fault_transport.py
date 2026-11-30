"""Response loss retains the real request and only interrupts the selected call."""
import asyncio
import json

import httpx
import pytest

from fault_transport import ResponseBarrier


def test_committed_response_is_held_and_replayed_unchanged():
    async def scenario():
        calls, pauses = [], []
        async def upstream(request):
            calls.append(request)
            return httpx.Response(201, json={'accepted': len(calls) == 1})
        barrier = ResponseBarrier('http://127.0.0.1:8108',
            lambda method, path, body: method == 'POST' and body.get('subject') == 'test-auction',
            on_commit=lambda: pauses.append('paused'), committed_result=lambda row: row['accepted'])
        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
            barrier.client = client
            body = json.dumps({'subject': 'test-auction'}).encode()
            headers = {'authorization': 'Bearer test-service-token', 'idempotency-key': 'test-event'}
            pending = asyncio.create_task(barrier.forward('POST', '/internal/v1/events', headers, body))
            await asyncio.wait_for(barrier.committed.wait(), 1)
            assert not pending.done() and pauses == ['paused']
            barrier.release.set()
            assert (await pending).json() == {'accepted': True}
            changed_key = {**headers, 'idempotency-key': 'different-event'}
            await barrier.forward('POST', '/internal/v1/events', changed_key, body)
            assert not barrier.redelivered.is_set()
            assert barrier.repeated_result is None
            second = await barrier.forward('POST', '/internal/v1/events', headers, body)
            assert second.status_code == 201 and barrier.redelivered.is_set()
            assert barrier.repeated_result == {'accepted': False}
            assert len(calls) == 3 and calls[0].content == calls[2].content == body
            assert calls[0].headers['authorization'] == calls[2].headers['authorization']
            assert calls[0].headers['idempotency-key'] == calls[2].headers['idempotency-key']
    asyncio.run(scenario())


def test_failure_or_other_subject_does_not_arm_barrier():
    async def scenario():
        statuses = iter([503, 201, 201])
        async def upstream(request):
            return httpx.Response(next(statuses), json={'status': 'test-outcome'})
        barrier = ResponseBarrier('http://127.0.0.1:8108',
                                   lambda method, path, body: body.get('subject') == 'test-auction',
                                   committed_result=lambda row: row['status'] == 'succeeded')
        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
            barrier.client = client
            await barrier.forward('POST', '/internal/v1/events', {}, b'{"subject":"test-auction"}')
            await barrier.forward('POST', '/internal/v1/events', {}, b'{"subject":"test-other"}')
            await barrier.forward('POST', '/internal/v1/events', {}, b'{"subject":"test-auction"}')
            assert not barrier.committed.is_set() and barrier.captured is None
    asyncio.run(scenario())


@pytest.mark.parametrize('url', ['http://example.test', 'https://127.0.0.1', 'http://localhost'])
def test_barrier_refuses_nonlocal_dependency(url):
    with pytest.raises(ValueError):
        ResponseBarrier(url, lambda *args: True)
