import copy
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
from bt_runtime.modules import discover

ROOT = Path(__file__).resolve().parents[4]
MODULE = ROOT / 'services/communications/modules/seller-workspace'
spec = importlib.util.spec_from_file_location('seller_summary', MODULE / 'summary.py')
summary = importlib.util.module_from_spec(spec)
spec.loader.exec_module(summary)
FIXTURES = json.loads((ROOT / 'packages/contracts-comms/seller-workspace/fixtures.json').read_text())
ACTOR = UUID(FIXTURES['success']['actor_id'])
OTHER = UUID('00000000-0000-4000-8000-000000000099')


class Source:
    def __init__(self, data=None, status=200, delay=0):
        self.data, self.status, self.delay, self.calls = data, status, delay, []

    async def request(self, method, path, **kwargs):
        import asyncio
        self.calls.append((path, kwargs))
        await asyncio.sleep(self.delay)
        return httpx.Response(self.status, json=self.data)


def sources():
    data = copy.deepcopy(FIXTURES['success'])
    return {name: Source(data) for name in ('catalog', 'auction', 'orders', 'communications')}


def person(org=None):
    return SimpleNamespace(actor=SimpleNamespace(subject_id=ACTOR, organization_id=org))


async def compose(upstreams, **kwargs):
    return await summary.compose(upstreams, kwargs.pop('person', person()), 'Bearer test', 'request',
                                 kwargs.pop('tab', 'live'), kwargs.pop('limit', 20), kwargs.pop('cursors', {}))


@pytest.mark.asyncio
async def test_independent_failure_and_no_invented_history():
    upstreams = sources()
    upstreams['auction'].status = 503
    result = await compose(upstreams)
    assert result['sections']['bids'] == {'state': 'unavailable', 'data': None}
    assert result['sections']['listings']['data']['total'] == 1000
    assert result['sections']['offers']['state'] == 'available'
    assert result['sections']['sales']['state'] == 'unavailable'


@pytest.mark.asyncio
@pytest.mark.parametrize('field,value', [('actor_id', str(OTHER)), ('organization_id', str(OTHER))])
async def test_wrong_scope_never_exposes_totals(field, value):
    upstreams = sources()
    upstreams['catalog'].data = {**upstreams['catalog'].data, field: value}
    result = await compose(upstreams)
    assert result['sections']['listings'] == {'state': 'unavailable', 'data': None}


@pytest.mark.asyncio
async def test_wrong_row_owner_and_private_fields_fail_closed():
    for change in ({'seller_id': str(OTHER)}, {'maximum_minor': 900000}, {'currency': 'LBP'}):
        upstreams = sources()
        upstreams['catalog'].data = copy.deepcopy(FIXTURES['success'])
        upstreams['catalog'].data['items'][0].update(change)
        assert (await compose(upstreams))['sections']['listings']['state'] == 'unavailable'


@pytest.mark.asyncio
async def test_source_denial_discards_entire_composition():
    upstreams = sources()
    upstreams['auction'].status = 403
    with pytest.raises(Exception) as error:
        await compose(upstreams)
    assert error.value.status == 403


@pytest.mark.asyncio
async def test_timeout_preserves_other_cards():
    upstreams = sources()
    upstreams['auction'].delay = .7
    result = await compose(upstreams)
    assert result['sections']['bids']['state'] == 'unavailable'
    assert result['sections']['listings']['state'] == 'available'


@pytest.mark.asyncio
async def test_independent_cursor_and_totals():
    upstreams = sources()
    await compose(upstreams, cursors={'bids': OTHER})
    assert upstreams['auction'].calls[0][1]['params']['cursor'] == str(OTHER)
    assert 'cursor' not in upstreams['catalog'].calls[0][1]['params']
    assert upstreams['catalog'].calls[0][1]['params']['actor_id'] == str(ACTOR)


@pytest.mark.parametrize('fixture', ['success', 'lost_response'])
def test_contract_and_pending_reference(fixture):
    data = summary.Summary.model_validate(FIXTURES[fixture])
    assert data.total == 1000
    if fixture == 'lost_response':
        assert str(data.items[0].operation_id).endswith('0004')
        assert data.items[0].state == 'pending'


def test_published_schema_matches_runtime():
    assert json.loads((ROOT / 'packages/contracts-comms/seller-workspace/schema.json').read_text()) == summary.Summary.model_json_schema()


@pytest.mark.parametrize('change', [ {'amount_minor': True}, {'amount_minor': 1.5}, {'amount_minor': -1},
    {'revision': 0}, {'state': 'pending'}, {'tab': 'sold'}, {'next_review_at': '2026-11-16T12:00:00+03:00'}])
def test_malformed_rows(change):
    row = {**FIXTURES['success']['items'][0], **change}
    with pytest.raises(ValueError):
        summary.Row.model_validate(row)


@pytest.mark.asyncio
async def test_released_source_only_and_duplicate_rejected():
    upstreams = sources()
    data = copy.deepcopy(FIXTURES['success'])
    data['items'][0].update(state='released', tab='sold')
    upstreams['orders'].data = data
    assert (await compose(upstreams, tab='sold'))['sections']['sales']['state'] == 'available'
    data['items'] *= 2
    assert (await compose(upstreams, tab='sold'))['sections']['sales']['state'] == 'unavailable'


@pytest.mark.asyncio
async def test_route_denies_wrong_organization_before_sources():
    from fastapi import FastAPI
    from fastapi.responses import JSONResponse
    from bt_contracts_core.errors import PublicError
    app = FastAPI()
    app.include_router(discover(MODULE)[0].load('routes.py:router'))
    upstreams = sources()
    upstreams['identity'] = Source({'actor': {'subject_id':str(ACTOR),'organization_id':str(OTHER),'session_id':'test'}})
    app.state.seller_workspace_clients = upstreams

    @app.middleware('http')
    async def context(request, call_next):
        request.state.request_id = 'test'
        return await call_next(request)

    @app.exception_handler(PublicError)
    async def error(request, exc):
        return JSONResponse({'code':exc.code}, status_code=exc.status)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test') as client:
        response = await client.get('/v2/seller/workspace',headers={'Authorization':'Bearer test'})
        assert response.status_code == 403
        assert not upstreams['catalog'].calls
        response = await client.get('/v2/seller/workspace?limit=51',headers={'Authorization':'Bearer test'})
        assert response.status_code == 422


@pytest.mark.asyncio
async def test_empty_first_page_with_positive_total_is_unavailable():
    upstreams = sources()
    upstreams['catalog'].data = {**FIXTURES['success'], 'items': [], 'next_cursor': None}
    assert (await compose(upstreams))['sections']['listings']['state'] == 'unavailable'


@pytest.mark.asyncio
async def test_repeating_cursor_is_unavailable():
    upstreams = sources()
    cursor = UUID(FIXTURES['success']['next_cursor'])
    assert (await compose(upstreams, cursors={'listings':cursor}))['sections']['listings']['state'] == 'unavailable'


@pytest.mark.parametrize('state', ['pending', 'held'])
def test_waiting_requires_responsible_person(state):
    row = {**FIXTURES['lost_response']['items'][0], 'state':state, 'next_actor':None}
    with pytest.raises(ValueError):
        summary.Row.model_validate(row)


@pytest.mark.asyncio
async def test_truncated_first_page_requires_cursor():
    upstreams = sources()
    upstreams['catalog'].data = {**FIXTURES['success'], 'next_cursor': None}
    assert (await compose(upstreams))['sections']['listings']['state'] == 'unavailable'


@pytest.mark.asyncio
async def test_thousand_rows_are_reachable_with_source_totals():
    class Pages(Source):
        async def request(self, method, path, **kwargs):
            cursor = kwargs['params'].get('cursor')
            offset = int(UUID(cursor)) if cursor else 0
            rows = [{**FIXTURES['success']['items'][0], 'id':str(UUID(int=index+1))} for index in range(offset, min(offset+20,1000))]
            return httpx.Response(200,json={**FIXTURES['success'], 'items':rows,
                'next_cursor':rows[-1]['id'] if offset+20<1000 else None})
    upstreams=sources()
    upstreams['catalog']=Pages()
    cursor=None
    seen=[]
    for _ in range(50):
        page=(await compose(upstreams,cursors={'listings':UUID(cursor)} if cursor else {}))['sections']['listings']['data']
        assert page['total']==1000
        seen.extend(row['id'] for row in page['items'])
        cursor=page['next_cursor']
    assert cursor is None
    assert len(set(seen))==1000


@pytest.mark.parametrize('review_at', ['2026-11-16T11:59:59Z', '2026-11-16T12:00:00Z', '2026-11-16T12:00:01Z'])
def test_review_boundary_never_settles_pending_operation(review_at):
    row=summary.Row.model_validate({**FIXTURES['lost_response']['items'][0], 'next_review_at':review_at})
    assert row.state=='pending'
    assert str(row.operation_id)==FIXTURES['lost_response']['items'][0]['operation_id']
