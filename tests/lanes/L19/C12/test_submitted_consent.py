"""Submitted-request ownership checks with local dependency responses."""
import importlib.util
import sys
import types
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
from bt_contracts_core.errors import PublicError

ROOT = Path(__file__).resolve().parents[4]
package = types.ModuleType('eligibility_consent_checks')
package.__path__ = [str(ROOT / 'services/eligibility/modules/consent')]
sys.modules[package.__name__] = package
spec = importlib.util.spec_from_file_location(package.__name__ + '.routes', Path(package.__path__[0]) / 'routes.py')
routes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(routes)


@pytest.mark.asyncio
@pytest.mark.parametrize('changed,code', [(None, 'evidence_required'), ('buyer', 'request_binding_changed'),
    ('brand', 'request_binding_changed'), ('revision', 'request_binding_changed')])
async def test_submitted_consent_is_exact_and_personal(monkeypatch, changed, code):
    buyer, brand, identifier = UUID(int=1), UUID(int=2), UUID(int=3)
    source = dict(id=str(identifier), buyer_id=str(buyer), brand_id=str(brand), revision=1, status='submitted')
    if changed == 'buyer':
        source['buyer_id'] = str(UUID(int=99))
    if changed == 'brand':
        source['brand_id'] = str(UUID(int=99))
    if changed == 'revision':
        source['revision'] = 2
    paths = []
    class Catalog:
        async def request(self, method, path, **kwargs):
            paths.append(path)
            return httpx.Response(404) if 'request-drafts' in path else httpx.Response(200, json=source)
    class Identity:
        async def request(self, *args, **kwargs):
            return httpx.Response(200, json=dict(id=str(brand), kind='brand', state='active',
                platform_onboarded=True, authenticated_business=True, capabilities=['customization']))
    class Rows:
        async def fetchrow(self, *args):
            return None
    @asynccontextmanager
    async def acquire():
        yield Rows()
    async def actor(*args):
        return SimpleNamespace(actor=SimpleNamespace(subject_id=buyer))
    monkeypatch.setattr(routes, 'actor', actor)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(catalog=Catalog(), identity=Identity(),
        pool=SimpleNamespace(acquire=acquire))), headers={'authorization': 'Bearer test-access', 'Idempotency-Key': 'test-consent-operation'},
        state=SimpleNamespace(request_id='test-submitted-consent'), url=SimpleNamespace(path='/v1/consents'))
    body = routes.Consent(request_id=identifier, brand_id=brand, request_revision=1, purpose='brand-request-identity',
        policy_version='demo-identity-v1', decision='agree')
    with pytest.raises(PublicError) as failure:
        await routes.consent(body, request)
    assert failure.value.code == code
    assert paths == [f'/v1/request-drafts/{identifier}', f'/v2/customization-requests/{identifier}']
