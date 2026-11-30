"""Private capture retains the exact simulator bytes that pass signature verification."""

from base64 import b64decode
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
import inspect

from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient
import pytest
from bt_runtime.modules import Module


@pytest.mark.asyncio
@pytest.mark.parametrize('enabled', [False, True])
async def test_capture_records_only_the_actual_generated_callback(modules, monkeypatch, enabled):
    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/payments'
    endpoint = Module(id='L13.payments', root=root, routes=(), migrations=(), authorization=None,
                      fixtures={}, hooks={}, workers=()).load('routes.py:simulate')
    route = inspect.getmodule(endpoint)
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-local-callback-signing-secret')
    order_id, attempt_id, buyer_id, quote_id = [uuid4() for _ in range(4)]
    order = dict(id=order_id, buyer_id=buyer_id, organization_id=None)
    attempt = dict(order_id=order_id, buyer_id=buyer_id, quote_id=quote_id, quote_revision=1,
                   currency='USD', total_minor=515000, route='card', reference='SIM-' + str(attempt_id), sequence=0)
    writes, processed = [], []
    posted_capture = None

    async def fetchrow(sql, *args):
        if 'JOIN l13_payment_origins' in sql:
            assert args == (attempt_id,)
            assert 'c.event_id=o.confirmation_event_id AND c.attempt_id=g.attempt_id' in sql
            return posted_capture
        return attempt if sql.startswith('SELECT * FROM l13_payment_attempts') else order

    async def execute(sql, *args):
        assert 'INSERT INTO l13_simulator_callback_captures' in sql
        writes.append(args)

    async def lock(tx, selected):
        assert selected == order_id
        return order

    async def process(tx, callback, reference):
        processed.append(callback)
        return {'paid': True, 'status': 'succeeded'}

    async def command(pool, actor, key, action, body, apply, **kwargs):
        return await apply(tx)

    async def current(tx, selected, value):
        return value

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    tx = SimpleNamespace(fetchrow=fetchrow, execute=execute)
    monkeypatch.setattr(route, 'lock_order', lock)
    monkeypatch.setattr(route, 'process', process)
    monkeypatch.setattr(route, 'command', command)
    monkeypatch.setattr(route, 'current_payment_result', current)
    monkeypatch.setattr(route, 'unit_of_work', transaction)
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=buyer_id, organization_id=None), roles=['buyer'])
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=tx, native_callback_capture_enabled=enabled)),
                              state=SimpleNamespace(request_id='test-capture'))
    result = await endpoint(attempt_id, route.Simulate(outcome='confirmed'), request, actor, 'test-operation')
    assert result['paid'] is True
    assert len(processed) == 1
    assert len(writes) == int(enabled)
    if enabled:
        event_id, selected_attempt, raw, signature = writes[0]
        assert selected_attempt == attempt_id and event_id == processed[0].event_id
        assert raw == processed[0].model_dump_json().encode()
        assert route.verify(raw, signature) == processed[0]

        from service_app import orders_dependencies
        scopes = []
        monkeypatch.setattr(orders_dependencies, 'service', lambda request, scope: scopes.append(scope))
        posted_capture = dict(event_id=event_id, payload=raw, signature=signature)

        app = FastAPI()
        app.state.pool = tx
        app.state.native_callback_capture_enabled = True

        @app.middleware('http')
        async def request_id(request: Request, call_next):
            request.state.request_id = 'test-replay'
            return await call_next(request)

        app.include_router(route.router)
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            captured = await client.get(f'/internal/v1/payment-attempts/{attempt_id}/simulator-callbacks/confirmed')
            assert captured.status_code == 200
            assert captured.headers['cache-control'] == 'no-store'
            value = captured.json()
            assert value['event_id'] == str(event_id) and value['attempt_id'] == str(attempt_id)
            assert b64decode(value['body_base64'], validate=True) == raw
            assert value['signature'] == signature and scopes == ['orders']
            for _ in range(2):
                response = await client.post('/callbacks/v1/simulated', content=b64decode(value['body_base64']),
                                             headers={'X-BT-Signature': value['signature']})
                assert response.status_code == 200
        assert processed == [processed[0]] * 3
        assert len(writes) == 1

        posted_capture = None
        with pytest.raises(route.PublicError) as missing:
            await route.captured_confirmation(attempt_id, request)
        assert (missing.value.status, missing.value.code) == (404, 'capture_unknown')
    else:
        with pytest.raises(route.PublicError) as disabled:
            await route.captured_confirmation(attempt_id, request)
        assert (disabled.value.status, disabled.value.code) == (404, 'capture_unavailable')
