import importlib.util
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[4]


def load_runtime():
    path = ROOT / 'services/eligibility/runtime/service_app/main.py'
    spec = importlib.util.spec_from_file_location('l19_eligibility', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.asyncio
@pytest.mark.parametrize('failure', ['none', 'construct', 'startup', 'shutdown'])
async def test_dependency_lifecycle(monkeypatch, failure):
    runtime = load_runtime()
    closed = []
    created = []

    class Client:
        def __init__(self, name, origin, **budgets):
            if failure == 'construct' and name == 'catalog':
                raise RuntimeError('construction failed')
            self.name = name
            created.append((name, origin, budgets))

        async def aclose(self):
            closed.append(self.name)
            if failure == 'shutdown' and self.name == 'catalog':
                raise RuntimeError('close failed')

    @asynccontextmanager
    async def original(app):
        assert app.state.identity.name == 'identity'
        assert app.state.catalog.name == 'catalog'
        if failure == 'startup':
            raise RuntimeError('startup failed')
        yield

    app = SimpleNamespace(state=SimpleNamespace(), router=SimpleNamespace(lifespan_context=original))
    monkeypatch.setattr(runtime, 'foundation_app', lambda settings: app)
    monkeypatch.setattr(runtime, 'DependencyClient', Client)
    monkeypatch.setenv('BT_IDENTITY_API_URL', 'http://identity:8000')
    monkeypatch.setenv('BT_CATALOG_API_URL', 'http://catalog:8000')
    runtime.create_app(SimpleNamespace(auth_public_key='', service_auth_public_key=''))

    async def enter():
        async with app.router.lifespan_context(app):
            pass

    if failure == 'none':
        await enter()
    else:
        with pytest.raises(RuntimeError):
            await enter()
    assert closed == (['identity'] if failure == 'construct' else ['catalog', 'identity'])
    for name, origin, budgets in created:
        assert origin == 'http://' + name + ':8000'
        assert budgets == {'timeout': 1.2, 'concurrency': 4}


def test_fragment_extends_only_existing_processes():
    source = (ROOT / 'infra/compose/L19.yaml').read_text()
    assert 'BT_SERVICE_NAME: identity' in source
    assert 'BT_SERVICE_NAME: eligibility' in source
    assert 'BT_EVENT_PRIVATE_KEY' not in source
    assert 'build:' not in source
    assert 'image:' not in source


@pytest.mark.parametrize('service', ['identity', 'eligibility'])
def test_image_defaults_select_the_authoritative_service(service):
    source = (ROOT / f'services/{service}/runtime/Dockerfile').read_text()
    assert source.count(f'ARG SERVICE_PATH=services/{service}') == 2
    assert 'services/_template' not in source


@pytest.mark.parametrize('service', ['identity', 'eligibility'])
def test_full_additive_migration_plan(service):
    from bt_runtime.app.db import migration_steps
    from bt_runtime.modules import discover

    root = ROOT / 'services' / service / 'modules'
    modules = discover(root)
    steps = migration_steps(root)
    names = [row[0] for row in steps]
    expected = [module.id + '/' + path.name for module in modules for path in module.migrations]
    assert names[-len(expected):] == expected
    assert len(names) == len(set(names))
    for module in modules:
        for path in module.migrations:
            assert path.name.startswith(module.id[:3] + '_')
    assert all(len(checksum) == 64 for _, checksum, _ in steps)


def test_absent_modules_are_safe(tmp_path):
    from bt_runtime.modules import discover
    from bt_runtime.app.db import migration_steps

    assert discover(tmp_path / 'absent') == []
    assert all('/' not in name for name, _, _ in migration_steps(tmp_path / 'absent'))


@pytest.mark.asyncio
@pytest.mark.parametrize('dependency', ['identity', 'catalog'])
async def test_dependency_timeout_circuit_and_isolation(dependency):
    import asyncio
    import httpx
    from bt_bulkheads import DependencyClient, Unavailable

    async def slow(request):
        await asyncio.sleep(.05)
        return httpx.Response(200, json={'state': 'ready'})

    client = DependencyClient(dependency, 'http://' + dependency, timeout=.01,
                              failure_threshold=1, cooldown=.01,
                              transport=httpx.MockTransport(slow))
    other = DependencyClient('other', 'http://other', transport=httpx.MockTransport(
        lambda request: httpx.Response(403)))
    try:
        result = await client.request('GET', '/v1/current')
        assert isinstance(result, Unavailable) and result.reason == 'timeout'
        assert (await client.request('GET', '/v1/current')).reason == 'circuit_open'
        assert (await other.request('GET', '/v1/current')).status_code == 403
        await asyncio.sleep(.02)
        client.client._transport = httpx.MockTransport(lambda request: httpx.Response(200))
        assert (await client.request('GET', '/v1/current')).status_code == 200
        assert client._active == 0
    finally:
        await client.aclose()
        await other.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize('dependency', ['identity', 'catalog'])
async def test_dependency_budget_sheds_and_rejects_origin_escape(dependency):
    import asyncio
    import httpx
    from bt_bulkheads import DependencyClient

    entered, release = asyncio.Event(), asyncio.Event()

    async def held(request):
        entered.set()
        await release.wait()
        return httpx.Response(200)

    client = DependencyClient(dependency, 'http://' + dependency, concurrency=1,
                              transport=httpx.MockTransport(held))
    task = asyncio.create_task(client.request('GET', '/v1/current'))
    try:
        await asyncio.wait_for(entered.wait(), 1)
        assert (await client.request('GET', '/v1/current')).reason == 'saturated'
        for path in ['//other/private', 'https://other/private']:
            with pytest.raises(ValueError):
                await client.request('GET', path)
    finally:
        release.set()
        await task
        await client.aclose()


@pytest.mark.parametrize('service', ['identity', 'eligibility'])
def test_runtime_lane_selection_admits_all_published_lanes(service):
    import re

    source = (ROOT / 'services' / service / 'runtime/run_tests.py').read_text()
    pattern = re.search(r"re.fullmatch\(r'([^']+)'", source).group(1)
    for lane in range(26):
        assert re.fullmatch(pattern, f'L{lane:02}')
    for invalid in ['L26', 'L99', '../L19', 'L1']:
        assert not re.fullmatch(pattern, invalid)


@pytest.mark.parametrize('service', ['identity', 'eligibility'])
def test_runtime_discovery_bounds_and_migration_plan(service, tmp_path, monkeypatch):
    import json
    import re
    from bt_runtime import modules
    from bt_runtime.app.db import migration_steps

    # Start from the foundation bounds to prove each service establishes its own.
    monkeypatch.setattr(modules, 'MODULE_ID', re.compile(r'^L(0[1-9]|1[01])\.[a-z][a-z0-9.-]+$'))
    monkeypatch.setattr(modules, 'MIGRATION', re.compile(r'^L(0[1-9]|1[01])_[0-9]{4}_[a-z0-9_]+\.sql$'))
    package = ROOT / 'services' / service / 'runtime/service_app/__init__.py'
    spec = importlib.util.spec_from_file_location('l19_' + service + '_discovery', package)
    spec.loader.exec_module(importlib.util.module_from_spec(spec))

    def fragment(lane, migration_lane=None):
        directory = tmp_path / lane
        directory.mkdir(exist_ok=True)
        filename = (migration_lane or lane) + '_0001_sample.sql'
        (directory / filename).write_text('CREATE TABLE sample (id integer);')
        (directory / 'module.json').write_text(json.dumps({
            'version': 1, 'id': lane + '.sample', 'migrations': [filename],
        }))
        return directory

    for number in range(26):
        fragment(f'L{number:02}')
    discovered = modules.discover(tmp_path)
    assert [module.id for module in discovered] == [f'L{number:02}.sample' for number in range(26)]
    steps = migration_steps(tmp_path)
    assert [name for name, _, _ in steps if '/' in name] == [
        f'L{number:02}.sample/L{number:02}_0001_sample.sql' for number in range(26)]
    for lane in ['L26', 'L99', 'L1']:
        directory = fragment(lane)
        with pytest.raises(ValueError, match='Invalid module registration'):
            modules.discover(tmp_path)
        (directory / 'module.json').unlink()
    fragment('L19', 'L18')
    with pytest.raises(ValueError, match='Migrations must carry their lane'):
        modules.discover(tmp_path)
