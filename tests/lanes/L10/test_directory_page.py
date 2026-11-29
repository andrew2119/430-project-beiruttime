import asyncio
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover

BRAND = UUID("20000000-0000-4000-8000-000000000001")
OTHER_BRAND = UUID("20000000-0000-4000-8000-000000000002")
MODULES = Path("/app/modules")
if not MODULES.is_dir():
    MODULES = Path(__file__).resolve().parents[3] / "services" / "catalog" / "modules"


def options_module():
    return next(module for module in discover(MODULES) if module.id == "L10.options-color")


def directory_profile(**overrides):
    return {'organization_id': str(BRAND), 'revision': 1, 'display_name': 'Sample Atelier',
            'kind': 'brand', 'sample': True, 'capabilities': ['customization'], 'contact': 'Sample contact',
            'visit_en': 'By request', 'visit_ar': 'حسب الطلب', 'scope_en': 'Sample customization',
            'scope_ar': 'تخصيص نموذجي', **overrides}


def business(organization_id):
    return {'id': organization_id, 'public_name': 'Sample Atelier', 'kind': 'brand',
            'capabilities': ['customization'], 'state': 'active', 'revision': 1, 'sample': True,
            'platform_onboarded': True, 'authenticated_business': True,
            'independent_watch_authentication_required': False}


def identity(request):
    assert request.method == 'GET' and request.url.path.startswith('/v1/businesses/')
    return httpx.Response(200, json=business(request.url.path.rsplit('/', 1)[1]))


async def read_brands(page, after=None):
    clients = {
        'identity': DependencyClient('identity', 'http://identity', transport=httpx.MockTransport(identity)),
        'directory': DependencyClient('directory', 'http://directory',
            transport=httpx.MockTransport(lambda request: httpx.Response(200, json=page))),
    }
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(l10_clients=clients)),
        state=SimpleNamespace(request_id='directory-page-test'))
    try:
        return await options_module().load('dependencies.py:brands')(request, after)
    finally:
        for client in clients.values():
            await client.aclose()


def test_directory_page_with_total_returns_the_brand_list():
    # The directory answers every page with its published total next to the items and cursor.
    page = {'total': 1, 'items': [directory_profile()], 'next_after': None}
    result = asyncio.run(read_brands(page))
    assert result['next_after'] is None
    assert [item['organization_id'] for item in result['items']] == [str(BRAND)]
    assert result['items'][0]['name'] == {'en': 'Sample Atelier', 'ar': 'Sample Atelier'}


def test_directory_page_with_total_keeps_the_next_page_cursor():
    page = {'total': 2, 'items': [directory_profile()], 'next_after': str(BRAND)}
    result = asyncio.run(read_brands(page))
    assert result['next_after'] == str(BRAND) and len(result['items']) == 1
    page = {'total': 2, 'items': [directory_profile(organization_id=str(OTHER_BRAND))]}
    result = asyncio.run(read_brands(page, after=BRAND))
    assert result['next_after'] is None
    assert [item['organization_id'] for item in result['items']] == [str(OTHER_BRAND)]


@pytest.mark.parametrize('page', [
    {'total': 1, 'items': [directory_profile()], 'next_after': None, 'unexpected': True},
    {'total': '1', 'items': [directory_profile()], 'next_after': None},
    {'total': -1, 'items': [directory_profile()], 'next_after': None},
])
def test_directory_page_still_refuses_unknown_or_invalid_fields(page):
    with pytest.raises(PublicError) as error:
        asyncio.run(read_brands(page))
    assert error.value.status == 503
