import copy
import json
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover

from test_summary import ACTOR, OTHER, FIXTURES, MODULE, Source, sources

ROOT = Path(__file__).resolve().parents[4]
RECORD = FIXTURES['success']['items'][0]['id']
OPERATION = '00000000-0000-4000-8000-000000000004'


def record(section='questions', **changes):
    row = copy.deepcopy(FIXTURES['success']['items'][0])
    row.update(changes)
    return {'schema_version': 2, 'actor_id': str(ACTOR), 'organization_id': None,
            'section': section, 'row': row, 'actions': ['reply'] if section == 'questions' else ['decline']}


def command():
    return {'operation_id': OPERATION, 'expected_revision': 1,
            'watch_id': FIXTURES['success']['items'][0]['watch_id'], 'action': 'reply', 'text': 'Answer · إجابة'}


def app_for(source):
    app = FastAPI()
    app.include_router(discover(MODULE)[0].load('routes.py:router'))
    upstreams = sources()
    upstreams['identity'] = Source({'actor': {'subject_id': str(ACTOR), 'organization_id': None, 'session_id': 'test'}})
    upstreams['communications'] = source
    app.state.seller_workspace_clients = upstreams

    @app.middleware('http')
    async def context(request, call_next):
        request.state.request_id = 'test'
        return await call_next(request)

    @app.exception_handler(PublicError)
    async def error(request, exc):
        return JSONResponse({'code': exc.code}, status_code=exc.status)

    return app, upstreams


async def ask(source, method='GET', section='questions', body=None, query='expected_revision=1'):
    app, _ = app_for(source)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
        return await client.request(method, f'/v2/seller/workspace/records/{section}/{RECORD}?{query}',
                                    headers={'Authorization': 'Bearer test'}, json=body)


@pytest.mark.asyncio
async def test_record_open_and_exact_binding():
    source = Source(record())
    response = await ask(source)
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'private, no-store'
    assert source.calls[0][0] == f'/internal/v2/seller-records/questions/{RECORD}'
    assert source.calls[0][1]['params'] == {'actor_id': str(ACTOR), 'expected_revision': '1'}


@pytest.mark.asyncio
@pytest.mark.parametrize('change', [{'seller_id': str(OTHER)}, {'organization_id': str(OTHER)}, {'id': str(OTHER)}, {'maximum_minor': 10}])
async def test_private_record_scope_and_closed_fields(change):
    response = await ask(Source(record(**change)))
    assert response.status_code == 503
    assert 'row' not in response.json()


@pytest.mark.asyncio
@pytest.mark.parametrize('method', ['GET', 'POST'])
async def test_wrong_organization_denies_before_source(method):
    source = Source(record())
    response = await ask(source, method, body=command() if method == 'POST' else None, query=f'expected_revision=1&organization_id={OTHER}')
    assert response.status_code == 403
    assert not source.calls


@pytest.mark.asyncio
@pytest.mark.parametrize('status', [403, 409, 503])
async def test_source_denied_stale_and_unavailable(status):
    assert (await ask(Source(status=status))).status_code == status


@pytest.mark.asyncio
async def test_lost_response_retries_identical_operation():
    source = Source(record(revision=2, operation_id=OPERATION))
    first = await ask(source, 'POST', body=command())
    second = await ask(source, 'POST', body=command())
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert source.calls[0][1]['json'] == source.calls[1][1]['json'] == command()
    assert source.calls[0][1]['headers']['Idempotency-Key'] == OPERATION


@pytest.mark.asyncio
async def test_stale_read_never_enables_actions():
    assert (await ask(Source(record(revision=2)))).status_code == 409


@pytest.mark.asyncio
async def test_mismatched_receipt_is_uncertain():
    response = await ask(Source(record(revision=2, operation_id=str(OTHER))), 'POST', body=command())
    assert response.status_code == 503


@pytest.mark.asyncio
async def test_timeout_and_bounded_command():
    assert (await ask(Source(record(), delay=.7))).status_code == 503
    source = Source(record())
    assert (await ask(source, 'POST', body={**command(), 'text': 'x' * 20000})).status_code == 413
    assert not source.calls


@pytest.mark.asyncio
async def test_unsupported_bid_write_is_rejected():
    source = Source(record())
    assert (await ask(source, 'POST', section='bids', body=command())).status_code == 409
    assert not source.calls


def test_record_contract_schema():
    module = discover(MODULE)[0].load('actions.py:Record')
    assert json.loads((ROOT / 'packages/contracts-comms/seller-workspace/action-schema.json').read_text()) == module.model_json_schema()
