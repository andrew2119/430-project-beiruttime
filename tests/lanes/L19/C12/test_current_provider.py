"""Current dependency contract checks; local responses prove no connected authority."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import pytest
from test_adapter import routes

ROOT = Path(__file__).resolve().parents[4]
spec = importlib.util.spec_from_file_location('eligibility_current_checks', ROOT / 'services/eligibility/runtime/service_app/current.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


@pytest.mark.asyncio
async def test_registered_current_reads_share_the_command_transaction(current):
    seen = []
    class Provider:
        async def load(self, tx, *args):
            seen.append(tx)
            return current
    tx = object()
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(eligibility_current=Provider())),
        headers={'authorization': 'Bearer test-access'})
    person = SimpleNamespace(actor=SimpleNamespace(subject_id=UUID(current['reviewer_id'])))
    assert await routes.context(request, UUID(int=9), person, tx) == routes.Current.model_validate(current).model_dump(mode='json')
    assert seen == [tx]


@pytest.mark.parametrize('field', ['watch_id', 'identity_current', 'commitment_current', 'source_facts_current', 'synthetic_identity_pass'])
def test_missing_source_facts_never_default_to_success(field):
    facts = dict(id=UUID(int=1), buyer_id=UUID(int=2), brand_id=UUID(int=3), revision=1,
        watch_id=UUID(int=4), identity_current=True, commitment_current=True, source_facts_current=True, synthetic_identity_pass=True)
    del facts[field]
    with pytest.raises(ValueError):
        module.RequestFacts.model_validate(facts)


def test_published_committed_quote_has_no_preview_deadline():
    facts = dict(quote_id=UUID(int=1), quote_revision=1, buyer_id=UUID(int=2), organization_id=UUID(int=3),
        source_id=UUID(int=4), source_revision=1, kind='brand', currency='USD', status='valid',
        economics='committed', accepted_at='2026-11-17T12:00:00+00:00', expires_at=None,
        schedule_id='usd-job-v2', policy_revision=2)
    assert module.QuoteFacts.model_validate(facts).expires_at is None
    for change in ({'economics': 'preview'}, {'kind': 'purchase'}, {'accepted_at': None}, {'expires_at': '2026-11-17T13:00:00+00:00'}):
        with pytest.raises(ValueError):
            module.QuoteFacts.model_validate(facts | change)


@pytest.mark.asyncio
@pytest.mark.parametrize('changed', [None, 'buyer', 'request_revision', 'quote_revision', 'brand', 'commitment'])
async def test_live_provider_binds_current_sources(monkeypatch, current, changed):
    ids = {key: UUID(current[key]) for key in ('subject_id', 'organization_id', 'request_id', 'watch_id', 'quote_id', 'reviewer_id', 'brand_approver_id')}
    consent = dict(buyer_id=ids['subject_id'], brand_id=ids['organization_id'], request_id=ids['request_id'],
        request_revision=1, revision=1, purpose='brand-request-identity')
    assignment = dict(reviewer_id=ids['reviewer_id'], brand_approver_id=ids['brand_approver_id'], quote_id=ids['quote_id'], revision=1)
    class Rows:
        async def fetchrow(self, query, *args):
            return assignment if 'assignments' in query else consent
    source = dict(id=str(ids['request_id']), buyer_id=str(ids['subject_id']), brand_id=str(ids['organization_id']),
        revision=1, watch_id=str(ids['watch_id']), identity_current=True, commitment_current=True, source_facts_current=True, synthetic_identity_pass=True)
    quote = dict(quote_id=str(ids['quote_id']), quote_revision=1, buyer_id=str(ids['subject_id']),
        organization_id=str(ids['organization_id']), source_id=str(ids['request_id']), source_revision=1,
        kind='brand', currency='USD', status='valid', economics='committed', accepted_at=current['now'],
        expires_at=None, schedule_id='usd-job-v2', policy_revision=2)
    brand = dict(id=str(ids['organization_id']), kind='brand', state='active', platform_onboarded=True,
        authenticated_business=True, capabilities=['customization'])
    if changed == 'buyer':
        quote['buyer_id'] = str(UUID(int=99))
    if changed == 'request_revision':
        source['revision'] = 2
    if changed == 'quote_revision':
        quote['quote_revision'] = True
    if changed == 'brand':
        brand['state'] = 'revoked'
    if changed == 'commitment':
        source['commitment_current'] = False
    async def principal(*args):
        return SimpleNamespace(actor=SimpleNamespace(subject_id=ids['reviewer_id']))
    monkeypatch.setattr(module, 'current_principal', principal)
    app = SimpleNamespace(state=SimpleNamespace(identity=object()))
    provider = module.CurrentProvider(app)
    async def read(name, *args, **kwargs):
        return {'catalog': source, 'pricing': quote, 'identity': brand}[name]
    monkeypatch.setattr(provider, 'read', read)
    if changed in ('buyer', 'request_revision', 'quote_revision'):
        with pytest.raises(ValueError):
            await provider.load(Rows(), UUID(int=20), ids['reviewer_id'], 'Bearer test-access')
    else:
        result = routes.Current.model_validate(await provider.load(Rows(), UUID(int=20), ids['reviewer_id'], 'Bearer test-access'))
        assert result.organization_current == (changed != 'brand')
        assert result.commitment_current == (changed != 'commitment')
        assert result.quote_id == ids['quote_id']


@pytest.mark.asyncio
@pytest.mark.parametrize('change,status', [({}, None), ({'expected_revision': 1}, 409),
    ({'reviewer_id': UUID(int=1)}, 403), ({'brand_approver_id': UUID(int=1)}, 403),
    ({'reviewer_id': UUID(int=7)}, 403)])
async def test_assignment_requires_current_revision_and_independence(monkeypatch, change, status):
    from contextlib import asynccontextmanager
    from fastapi import HTTPException
    from bt_runtime.principal import CurrentPrincipal
    statements = []
    class Rows:
        async def fetchrow(self, *args):
            return dict(buyer_id=UUID(int=1), status='active')
        async def fetchval(self, *args):
            return 0
        async def execute(self, *args):
            statements.append(args)
    @asynccontextmanager
    async def transaction(*args, **kwargs):
        yield Rows()
    async def person(*args):
        return CurrentPrincipal.model_validate(dict(actor=dict(subject_id=str(UUID(int=8)), session_id=str(UUID(int=9))),
            permissions=['eligibility.identity.assign']))
    async def event(*args):
        pass
    monkeypatch.setattr(routes, 'principal', person)
    monkeypatch.setattr(routes, 'unit_of_work', transaction)
    monkeypatch.setattr(routes, 'enqueue', event)
    body = routes.Assignment.model_validate(dict(expected_revision=0, reviewer_id=UUID(int=6),
        brand_approver_id=UUID(int=7), quote_id=UUID(int=5)) | change)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=object())), state=SimpleNamespace(request_id='test-assignment'))
    if status:
        with pytest.raises(HTTPException) as failure:
            await routes.assign(UUID(int=20), body, request)
        assert failure.value.status_code == status
        assert statements == []
    else:
        assert (await routes.assign(UUID(int=20), body, request))['revision'] == 1
        assert len(statements) == 2


@pytest.mark.asyncio
async def test_runtime_consumption_requires_authority_and_reads_inside_its_fence(monkeypatch):
    from contextlib import asynccontextmanager
    app = SimpleNamespace(state=SimpleNamespace())
    provider = module.CurrentProvider(app)
    command = SimpleNamespace(consent_id=UUID(int=20))
    actor = UUID(int=6)
    tx = object()
    with pytest.raises(ValueError):
        async with provider.consumption(tx, command, actor, 'Bearer test-access'):
            pytest.fail('Missing authority admitted consumption')
    held = []
    class Authority:
        @asynccontextmanager
        async def fence(self, body, subject, authorization):
            assert body is command and subject == actor
            assert authorization == 'Bearer test-access'
            held.append(True)
            try:
                yield
            finally:
                held.pop()
    app.state.eligibility_authority = Authority()
    async def load(connection, consent_id, subject, authorization):
        assert held == [True] and connection is tx
        assert consent_id == command.consent_id and subject == actor
        return {'test': 'locked-current'}
    monkeypatch.setattr(provider, 'load', load)
    with pytest.raises(OSError):
        async with provider.consumption(tx, command, actor, 'Bearer test-access') as facts:
            assert facts == {'test': 'locked-current'} and held == [True]
            raise OSError('test-command-rollback')
    assert not held


@pytest.mark.parametrize('source,deployed,package,symbol', [
    ('services/eligibility/runtime/service_app/current.py', '/app/service_app/current.py',
     None, 'RequestFacts'),
    ('services/eligibility/modules/decisions/routes.py', '/app/modules/decisions/routes.py',
     routes.__package__, 'Current'),
])
def test_deployed_import_uses_packaged_contract(source, deployed, package, symbol):
    from bt_contracts.eligibility.decisions import v1

    namespace = {'__name__': 'eligibility_deployed_checks', '__file__': deployed,
                 '__package__': package}
    exec(compile((ROOT / source).read_text(), deployed, 'exec'), namespace)
    assert namespace[symbol] is getattr(v1, symbol)
