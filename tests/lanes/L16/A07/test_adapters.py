from pathlib import Path
from types import SimpleNamespace
from uuid import UUID
import httpx
import pytest
from fastapi import FastAPI
from bt_runtime.app.auth import require_principal
from bt_runtime.modules import discover
from bt_contracts_core.errors import AccessDenied

ROOT = next(p for p in Path(__file__).resolve().parents if (p / 'services').is_dir())
proxy = next(m for m in discover(ROOT / 'services/auction/modules') if m.id == 'L06.proxy')
private_router = proxy.load('private.py:router')
workspace = next(m for m in discover(ROOT / 'services/communications/modules') if m.id == 'L06.buyer-workspace')
compose = workspace.load('composition.py:compose_current')
OWNER = '00000000-0000-4000-8000-000000000001'
OTHER = '00000000-0000-4000-8000-000000000002'
AUCTION = '00000000-0000-4000-8000-000000000003'


def app(provider=None):
    application = FastAPI()
    application.include_router(private_router)
    async def current():
        return SimpleNamespace(subject=OWNER)
    application.dependency_overrides[require_principal] = current
    if provider:
        application.state.proxy_private_v2 = provider
    return application


@pytest.mark.asyncio
@pytest.mark.parametrize('owner,status', [(OWNER,200),(OTHER,403)])
async def test_private_read_current_binding(owner,status):
    async def read(request, auction):
        return dict(schema_version=2, auction_id=str(auction), actor_id=owner,
                    revision=3, amount_minor=450000, active=False)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app(SimpleNamespace(read_current=read))), base_url='http://auction') as client:
        result = await client.get('/v2/auctions/'+AUCTION+'/maximum')
    assert result.status_code == status
    if status == 200:
        assert result.headers['cache-control'] == 'no-store'
        assert result.json()['amount_minor'] == 450000
    else:
        assert '450000' not in result.text


@pytest.mark.asyncio
async def test_private_absent_timeout_and_revoked():
    async def timeout(*args):
        raise TimeoutError
    async def denied(*args):
        from fastapi import HTTPException
        raise HTTPException(403)
    for provider, status in [(None,503),(SimpleNamespace(read_current=timeout),503),(SimpleNamespace(read_current=denied),403)]:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app(provider)),base_url='http://auction') as client:
            result = await client.get('/v2/auctions/'+AUCTION+'/maximum')
        assert result.status_code == status


class Source:
    def __init__(self, body, status=200):
        self.body, self.status, self.paths = body, status, []

    async def request(self, method, path, headers):
        self.paths.append(path)
        assert method == 'GET' and headers['Authorization'] == 'Bearer synthetic-token'
        return httpx.Response(self.status,json=self.body)


def row(index=3):
    return dict(is_demo=True, auction_id=str(UUID(int=index)),listing_id=AUCTION,buyer_id=OWNER,
                status='leading',lifecycle='live',current_price_minor=430000,currency='USD',revision=3,
                starts_at='2030-01-01T00:00:00Z',ends_at='2030-01-02T00:00:00Z')


@pytest.mark.asyncio
async def test_thousand_rows_use_bounded_pages_and_source_totals():
    seen = []
    for page in range(20):
        source = Source(dict(items=[row(page*50+i+1) for i in range(50)],total=1000,
                             next_cursor=str(page+1) if page < 19 else None))
        result = await compose(UUID(OWNER),'synthetic-token','read-1',source,view='leading',cursor=str(page))
        assert result['state'] == 'available' and result['total'] == 1000
        assert 'limit=50' in source.paths[0]
        assert 'buyer_id' not in result['items'][0]
        seen.extend(item['auction_id'] for item in result['items'])
    assert len(set(seen)) == 1000


@pytest.mark.asyncio
@pytest.mark.parametrize('body', [dict(items=[dict(row(),buyer_id=OTHER)],total=1),dict(items=[dict(row(),amount_minor=450000)],total=1),dict(items=[row()],total=0),dict(items=[dict(row(),status='outbid')],total=1)])
async def test_foreign_private_invalid_and_mismatched_pages_unavailable(body):
    result = await compose(UUID(OWNER),'synthetic-token','read-1',Source(body),view='leading')
    assert result == dict(schema_version=2,state='unavailable',items=[],total=None,next_cursor=None)


@pytest.mark.asyncio
async def test_denied_and_timeout_never_become_empty_success():
    with pytest.raises(AccessDenied):
        await compose(UUID(OWNER),'synthetic-token','read-1',Source({},403),view='won')
    class Timeout:
        async def request(self,*args,**kwargs):
            raise TimeoutError
    result = await compose(UUID(OWNER),'synthetic-token','read-1',Timeout(),view='won')
    assert result['state'] == 'unavailable'


@pytest.mark.asyncio
async def test_operation_fixtures_lookup_and_stable_submit():
    import json
    cases = json.loads((ROOT / 'packages/contracts-auction/proxy/fixtures/operations.v2.json').read_text())
    for case in cases:
        async def lookup(request, auction, operation):
            return case
        async def submit(request, auction, command):
            assert str(auction) == case['subject_id']
            assert request.headers['idempotency-key'] == case['operation_id']
            return case
        application = app(SimpleNamespace(lookup_current=lookup,submit_current=submit))
        # The receipt actor is a deterministic contract identity.
        async def current():
            return SimpleNamespace(subject=case['actor_id'])
        application.dependency_overrides[require_principal] = current
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application),base_url='http://auction') as client:
            path = '/v2/auctions/'+case['subject_id']+'/maximum'
            read = await client.get(path+'/operations/'+case['operation_id'])
            assert read.status_code == 200 and read.json() == case
            for _ in range(2):
                sent = await client.post(path,headers={'Idempotency-Key':case['operation_id']},json=dict(amount_minor=450000,fee_quote_id=case['quote_id'],expected_revision=2))
                assert sent.status_code == (409 if case['state'] == 'stale' else 200)
                assert 'amount_minor' not in sent.text


@pytest.mark.asyncio
async def test_published_current_result_fixture_and_wrong_utc():
    import json
    cases = json.loads((ROOT / 'packages/contracts-comms/buyer-workspace/fixtures/current.v2.json').read_text())
    case = cases[0]
    result = await compose(UUID(OWNER),'synthetic-token','read-1',Source(case['source']),view='won')
    assert result == case['response']
    malformed = dict(case['source'])
    malformed['items'] = [dict(malformed['items'][0],ended_at='2030-01-01T02:00:00+02:00')]
    assert (await compose(UUID(OWNER),'synthetic-token','read-1',Source(malformed),view='won'))['state'] == 'unavailable'


@pytest.mark.asyncio
@pytest.mark.parametrize('change', [dict(expected_revision=99),dict(quote_id=OTHER),dict(actor_id='00000000-0000-4000-8000-000000000099'),dict(operation_id=OTHER),dict(subject_id=OTHER)])
async def test_submit_receipt_must_match_immutable_command(change):
    import json
    case = json.loads((ROOT / 'packages/contracts-auction/proxy/fixtures/operations.v2.json').read_text())[0]
    async def submit(*args):
        return dict(case,**change)
    application = app(SimpleNamespace(submit_current=submit))
    async def current():
        return SimpleNamespace(subject=case['actor_id'])
    application.dependency_overrides[require_principal] = current
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application),base_url='http://auction') as client:
        result = await client.post('/v2/auctions/'+case['subject_id']+'/maximum',headers={'Idempotency-Key':case['operation_id']},json=dict(amount_minor=450000,fee_quote_id=case['quote_id'],expected_revision=2))
    assert result.status_code == 403


@pytest.mark.asyncio
@pytest.mark.parametrize('view', ['leading', 'won'])
async def test_requested_page_limit_is_enforced(view):
    import json
    template = json.loads((ROOT / 'packages/contracts-comms/buyer-workspace/fixtures/current.v2.json').read_text())[0]['source']['items'][0]
    for count in (50, 51):
        items = [dict(row(index + 1) if view == 'leading' else template, auction_id=str(UUID(int=index + 1))) for index in range(count)]
        body = dict(items=items, total=1000, next_cursor='next')
        if view == 'won':
            body.update(schema_version=2, state='available')
        result = await compose(UUID(OWNER), 'synthetic-token', 'read-1', Source(body), view=view)
        assert result['state'] == ('available' if count == 50 else 'unavailable')
        if count == 51:
            assert result['items'] == [] and result['total'] is None and result['next_cursor'] is None
