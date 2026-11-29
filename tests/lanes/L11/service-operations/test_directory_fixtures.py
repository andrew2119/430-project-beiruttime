"""The sample directory import publishes each business with that business's own staff token."""
import asyncio
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID
import httpx
import pytest
from bt_runtime.modules import discover
from L11.conftest import BRAND, DEALER


def directory_seed():
    roots = [Path(__file__).resolve().parents[4] / 'services/service-operations/modules', Path('/app/modules')]
    root = next(path for path in roots if path.is_dir())
    module = next(item for item in discover(root) if item.id == 'L11.directory')
    return module.load('fixtures.py:seed')


class SampleIdentity:
    def __init__(self, *_, **__):
        pass

    async def request(self, method, path):
        return httpx.Response(200, json={'sample': True})

    async def aclose(self):
        pass


def publish(monkeypatch, environment):
    seed = directory_seed()
    writes = []

    def handle(request):
        writes.append((request.url.path, request.headers['Authorization']))
        return httpx.Response(200, json={'organization_id': request.url.path.rsplit('/', 1)[-1]})

    def client(**options):
        return httpx.AsyncClient(transport=httpx.MockTransport(handle), **options)

    for name in ('BT_DEMO_ORGANIZATION_ID', 'BT_DEMO_BUSINESS_TOKEN', 'BT_DEMO_DEALER_ID', 'BT_DEMO_DEALER_TOKEN'):
        monkeypatch.delenv(name, raising=False)
    for name, value in environment.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setitem(seed.__globals__, 'DependencyClient', SampleIdentity)
    monkeypatch.setitem(seed.__globals__, 'httpx', SimpleNamespace(AsyncClient=client))
    return asyncio.run(seed(None)), writes


def test_sample_brand_and_dealer_each_publish_with_their_own_token(monkeypatch):
    # Regression: the dealer was published with the brand's token, which never holds the dealer's permission.
    result, writes = publish(monkeypatch, {'BT_DEMO_ORGANIZATION_ID': str(BRAND), 'BT_DEMO_BUSINESS_TOKEN': 'brand-token',
                                           'BT_DEMO_DEALER_ID': str(DEALER), 'BT_DEMO_DEALER_TOKEN': 'dealer-token'})
    assert writes == [(f'/v1/directory/businesses/{BRAND}', 'Bearer brand-token'),
                      (f'/v1/directory/businesses/{DEALER}', 'Bearer dealer-token')]
    assert [UUID(item['organization_id']) for item in result['profiles']] == [BRAND, DEALER]


def test_sample_dealer_without_its_own_token_publishes_nothing(monkeypatch):
    with pytest.raises(ValueError, match='dealer staff token'):
        publish(monkeypatch, {'BT_DEMO_ORGANIZATION_ID': str(BRAND), 'BT_DEMO_BUSINESS_TOKEN': 'brand-token',
                              'BT_DEMO_DEALER_ID': str(DEALER)})


def test_sample_brand_alone_still_publishes_with_the_brand_token(monkeypatch):
    _, writes = publish(monkeypatch, {'BT_DEMO_ORGANIZATION_ID': str(BRAND), 'BT_DEMO_BUSINESS_TOKEN': 'brand-token'})
    assert writes == [(f'/v1/directory/businesses/{BRAND}', 'Bearer brand-token')]
