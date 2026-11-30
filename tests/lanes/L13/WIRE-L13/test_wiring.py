"""Pure discovery and registration checks; no external connections."""

import importlib.util
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from importlib import import_module
from pathlib import Path
from subprocess import run
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[4]
RUNTIME = ROOT / "services/orders/runtime"
spec = importlib.util.spec_from_file_location("orders_bootstrap", RUNTIME / "service_app/bootstrap.py")
bootstrap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bootstrap)

from bt_runtime.modules import discover  # noqa: E402
from bt_runtime.app.db import migration_steps  # noqa: E402
from bt_runtime.app.settings import Settings  # noqa: E402


def test_all_lane_boundaries_and_missing_fragments(tmp_path):
    assert discover(tmp_path / "missing") == []
    for lane in range(26):
        leaf = tmp_path / f"lane{lane}"
        leaf.mkdir()
        (leaf / "module.json").write_text(json.dumps({"version": 1, "id": f"L{lane:02}.sample"}))
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(discover, [tmp_path, tmp_path]))
    assert results[0] == results[1]
    assert len(results[0]) == 26
    (tmp_path / "lane25/module.json").write_text('{"version":1,"id":"L26.sample"}')
    with pytest.raises(ValueError, match="Invalid module"):
        discover(tmp_path)


@pytest.fixture
def orders_namespaces(monkeypatch):
    monkeypatch.syspath_prepend(str(RUNTIME))
    for name, relative in (
        ("bt_contracts", "packages"),
        ("bt_contracts.orders", "packages/contracts-orders"),
        ("bt_contracts.catalog", "packages/contracts-catalog"),
        ("service_app", "services/orders/runtime/service_app"),
    ):
        try:
            namespace = import_module(name)
        except ModuleNotFoundError as exc:
            if exc.name != name:
                raise
            namespace = ModuleType(name)
            namespace.__path__ = []
            monkeypatch.setitem(sys.modules, name, namespace)
        monkeypatch.setattr(namespace, "__path__", [*namespace.__path__, str(ROOT / relative)])


def test_duplicate_module_denied(tmp_path):
    for name in ("first", "second"):
        leaf = tmp_path / name
        leaf.mkdir()
        (leaf / "module.json").write_text('{"version":1,"id":"L13.sample"}')
    with pytest.raises(ValueError, match="Duplicate module"):
        discover(tmp_path)


def test_full_additive_migration_plan():
    modules_path = ROOT / "services/orders/modules"
    steps = migration_steps(modules_path)
    names = [step[0] for step in steps]
    assert len(names) == len(set(names))
    assert names.index("L08.allocation/L08_0001_allocation.sql") < names.index(
        "L13.allocation/L13_0001_commitment.sql"
    )
    assert names.index("L13.allocation/L13_0003_notified_windows.sql") < names.index(
        "L13.allocation/L13_0004_quote_commitments.sql"
    )
    assert {module.id for module in discover(modules_path)} == {
        "L08.allocation", "L13.allocation", "L13.journal", "L13.payments", "L13.cancellations",
        "L21.brand-jobs", "L24.custody", "L24.refunds", "L24.releases",
    }


def test_service_identity_and_empty_application(tmp_path, orders_namespaces):
    app = bootstrap.create_app(Settings(database_url="unused", service_name="orders", modules_path=tmp_path))
    assert app.state.modules == []
    with pytest.raises(ValueError, match="service identity"):
        bootstrap.create_app(Settings(database_url="unused", service_name="catalog", modules_path=tmp_path))


def test_public_gateway_remains_bounded_and_internal_receipts_private():
    source = (ROOT / "web/registrations/L13.ts").read_text()
    assert source.count("{maxBodyBytes:65536,maxResponseBytes:262144,service:") == 14
    assert "/internal/" not in source
    assert "/callbacks/" not in source
    assert source.count("id:'l13-auction-winner'") == 1


def test_service_identity_and_empty_app(tmp_path, orders_namespaces):
    app = bootstrap.create_app(Settings(service_name="orders", database_url="unused", modules_path=tmp_path))
    assert app.state.settings.service_name == "orders"
    assert app.state.modules == []
    with pytest.raises(ValueError, match="service identity"):
        bootstrap.create_app(Settings(service_name="catalog", database_url="unused", modules_path=tmp_path))


@pytest.mark.asyncio
@pytest.mark.parametrize("dependency", ["identity", "pricing", "catalog", "communications"])
async def test_dependency_timeout_and_circuit_remain_unavailable(dependency):
    import asyncio
    import httpx
    from bt_bulkheads import DependencyClient, Unavailable

    async def delayed(request):
        await asyncio.sleep(0.05)
        return httpx.Response(200, json={"state": "confirmed"})

    client = DependencyClient(dependency, "http://source", timeout=0.005, concurrency=1,
                              failure_threshold=1, transport=httpx.MockTransport(delayed))
    try:
        result = await client.request("GET", "/internal/v1/current")
        assert isinstance(result, Unavailable)
        assert result.reason == "timeout"
        result = await client.request("GET", "/internal/v1/current")
        assert isinstance(result, Unavailable)
        assert result.reason == "circuit_open"
    finally:
        await client.aclose()


@pytest.fixture
def discover_contracts():
    discovery_file = ROOT / "infra/foundation/discover-contracts.py"
    spec = importlib.util.spec_from_file_location("contract_discovery", discovery_file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.discover


def test_contract_discovery_accepts_all_lanes_and_rejects_invalid_registrations(tmp_path, discover_contracts):
    registrations = tmp_path / "contracts/registrations"
    registrations.mkdir(parents=True)
    source = tmp_path / "packages/contracts-orders/allocation"
    source.mkdir(parents=True)
    (source / "v3.py").write_text('VERSION = 3\n')
    for lane in range(26):
        data = {"version": 1, "lane": f"L{lane:02}", "contracts": []}
        (registrations / f"L{lane:02}.json").write_text(json.dumps(data))
    data["contracts"] = [{"namespace": "orders.sample-contract.v3", "path": "packages/contracts-orders/allocation"}]
    (registrations / "L25.json").write_text(json.dumps(data))
    found = discover_contracts(tmp_path)
    assert [(entry["lane"], entry["namespace"], tmp_path / entry["path"]) for entry in found] == [
        ("L25", "orders.sample-contract.v3", source),
    ]
    sample_namespace = data["contracts"][0]["namespace"]
    data["contracts"].append(data["contracts"][0].copy())
    (registrations / "L25.json").write_text(json.dumps(data))
    with pytest.raises(ValueError, match="[Dd]uplicate contract namespace"):
        discover_contracts(tmp_path)
    data["contracts"].pop()
    for invalid_namespace in ("orders.sample-contract.v0", "orders.sample-contract.v_1"):
        data["contracts"][0]["namespace"] = invalid_namespace
        (registrations / "L25.json").write_text(json.dumps(data))
        with pytest.raises(ValueError):
            discover_contracts(tmp_path)
    data["contracts"][0]["namespace"] = sample_namespace
    data["contracts"][0]["path"] = "../outside"
    (registrations / "L25.json").write_text(json.dumps(data))
    with pytest.raises(ValueError):
        discover_contracts(tmp_path)


def test_contract_discovery_accepts_and_deduplicates_brand_jobs_namespace(tmp_path, discover_contracts):
    registrations = tmp_path / "contracts/registrations"
    registrations.mkdir(parents=True)
    source = "packages/contracts-orders/brand-jobs"
    (tmp_path / source).mkdir(parents=True)
    contract = {"namespace": "orders.brand-jobs.v1", "path": source}
    (registrations / "L21.json").write_text(json.dumps({
        "version": 1, "lane": "L21", "contracts": [contract],
    }))
    assert discover_contracts(tmp_path) == [{**contract, "lane": "L21"}]

    (registrations / "L22.json").write_text(json.dumps({
        "version": 1, "lane": "L22", "contracts": [contract],
    }))
    with pytest.raises(ValueError, match="[Dd]uplicate contract namespace"):
        discover_contracts(tmp_path)


@pytest.mark.parametrize("namespace", [
    "orders.brand_jobs.v1", "_orders.brand-jobs.v1", "orders.brand-jobs.v0", "orders.brand-jobs.v_1",
])
def test_contract_discovery_rejects_invalid_brand_jobs_namespace(
    tmp_path, discover_contracts, namespace,
):
    registrations = tmp_path / "contracts/registrations"
    registrations.mkdir(parents=True)
    source = "packages/contracts-orders/brand-jobs"
    (tmp_path / source).mkdir(parents=True)
    (registrations / "L21.json").write_text(json.dumps({
        "version": 1, "lane": "L21",
        "contracts": [{"namespace": namespace, "path": source}],
    }))
    with pytest.raises(ValueError):
        discover_contracts(tmp_path)


def test_brand_jobs_registration_lists_all_fixtures():
    source = ROOT / "packages/contracts-orders/brand-jobs"
    contracts = json.loads((ROOT / "contracts/registrations/L21.json").read_text())["contracts"]
    source_path = source.relative_to(ROOT).as_posix()
    registration, = [entry for entry in contracts if entry["path"] == source_path]
    assert registration["namespace"] == "orders.brand-jobs.v1"
    assert sorted(registration["fixtures"]) == sorted(
        path.relative_to(ROOT).as_posix() for path in (source / "fixtures").glob("*.json")
    )


def test_shared_bundle_includes_registered_brand_jobs_contract_and_fixtures(tmp_path):
    packager = ROOT / "infra/foundation/package-contracts.py"
    run([sys.executable, str(packager), str(tmp_path)], check=True)
    source = ROOT / "packages/contracts-orders/brand-jobs"
    packaged = tmp_path / "bt_contracts/orders/brand_jobs"
    assert (packaged / "contract.py").read_bytes() == (source / "contract.py").read_bytes()
    run([
        sys.executable, "-c",
        "from pathlib import Path\n"
        "from bt_contracts.orders.brand_jobs import contract\n"
        "assert contract.VERSION == 'orders.brand-jobs.v1'\n"
        "assert Path(contract.__file__).resolve() == "
        "Path('bt_contracts/orders/brand_jobs/contract.py').resolve()\n",
    ], cwd=tmp_path, check=True)
    for fixture in (source / "fixtures").glob("*.json"):
        assert (packaged / fixture.relative_to(source)).read_bytes() == fixture.read_bytes()


def test_actual_routes_are_registered_once(orders_namespaces):
    app = bootstrap.create_app(Settings(service_name="orders", database_url="unused",
                                        modules_path=ROOT / "services/orders/modules"))
    routes = [(method, route.path) for route in app.routes for method in getattr(route, "methods", [])]
    assert len(routes) == len(set(routes))
    for method, path in (
        ("POST", "/internal/v3/payment-notices"),
        ("POST", "/v1/exact-reservations"),
        ("GET", "/v1/orders/{order_id}/checkout"),
        ("POST", "/v1/reservations"),
        ("GET", "/v1/operations/{operation_id}"),
        ("GET", "/internal/v1/listing-invalidations/orders/{order_id}"),
    ):
        assert routes.count((method, path)) == 1


def test_operation_lookup_and_deterministic_outcomes():
    manifest = json.loads((ROOT / "contracts/registrations/L13.json").read_text())
    cases = json.loads((Path(__file__).parent / "outcomes.v1.json").read_text())
    assert {case["scenario"] for case in cases} == {"success", "denied", "stale", "lost_response"}
    for case in cases:
        assert case["sample"] is True
        result = case["result"]
        schema = manifest["outcome_schema"]
        assert set(result) == set(schema["required"])
        for field, rule in schema["properties"].items():
            value = result[field]
            if "const" in rule:
                assert value == rule["const"]
            elif "enum" in rule:
                assert value in rule["enum"]
            elif rule["type"] == "integer":
                assert type(value) is int and value >= rule["minimum"]
            elif rule["type"] == "string":
                assert isinstance(value, str)
            else:
                assert value is None or isinstance(value, str)
    assert len({case["result"]["operation_id"] for case in cases}) == 1
    assert cases[-1]["result"]["state"] == "pending"
    assert cases[-1]["result"]["next_actor"] == "operator"
    assert manifest["runtime"]["operations"]["payment_notice"]["producer"] == "communications"


@pytest.mark.asyncio
async def test_order_timeline_relay_uses_communications_service_audience(monkeypatch, orders_namespaces):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    allocation = next(module for module in discover(ROOT / "services/orders/modules") if module.id == "L08.allocation")
    workers = allocation.load("workers.py:outbox_relays")
    calls = []

    def headers(audience):
        calls.append(audience)
        return {"Authorization": "Bearer test-" + audience}

    monkeypatch.setitem(workers.__globals__, "delivery_headers", headers)
    dependencies = {name: SimpleNamespace(timeout=1) for name in ("catalog", "communications")}
    dependencies["catalog"].request = AsyncMock()
    operational, timeline = workers(None, dependencies)
    assert set(operational.clients) == {"catalog", "communications"}
    assert timeline.clients == {"communications-order-timeline": dependencies["communications"]}
    assert timeline.headers("communications-order-timeline") == {"Authorization": "Bearer test-communications"}

    event = {"source": "orders", "type": "orders.reserved.v1"}
    await operational.clients["catalog"].request(
        "POST", "/internal/v1/events", json=event, headers=operational.headers("catalog"),
    )
    dependencies["catalog"].request.assert_awaited_once_with(
        "POST", "/internal/v1/listing-invalidations/events", json=event,
        headers={"Authorization": "Bearer test-catalog"},
    )
    assert calls == ["communications", "catalog"]


def test_duplicate_route_rejected(tmp_path):
    leaf = tmp_path / "sample"
    leaf.mkdir()
    (leaf / "routes.py").write_text(
        'from fastapi import APIRouter\nrouter = APIRouter()\n'
        '@router.get("/health/live")\ndef duplicate():\n    return {}\n'
    )
    (leaf / "module.json").write_text(json.dumps({
        "version": 1, "id": "L13.sample", "routes": ["routes.py:router"]
    }))
    with pytest.raises(ValueError, match="Duplicate route"):
        bootstrap.create_app(Settings(service_name="orders", database_url="unused", modules_path=tmp_path))


@pytest.mark.asyncio
@pytest.mark.parametrize("sample", [False, True])
async def test_payment_notice_subscription_preserves_producer_envelope(monkeypatch, orders_namespaces, sample):
    import httpx
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from service_app import orders_dependencies, payment_notices

    order = {"id": uuid4(), "buyer_id": uuid4(), "revision": 2, "is_demo": sample}
    event_id = uuid4()
    enqueue = AsyncMock()
    monkeypatch.setattr(payment_notices, "enqueue", enqueue)
    await payment_notices.ensure_payment_notice(SimpleNamespace(fetchval=AsyncMock(return_value=event_id)),
                                               order, "payment-test")
    _, envelope, subscriptions = enqueue.call_args.args
    assert subscriptions == ["communications"]
    assert (envelope.id, envelope.source, envelope.type) == (
        event_id, "orders", "orders.payment-action-required.v3")
    assert envelope.subject == str(order["id"])
    assert envelope.data == {
        "order_id": str(order["id"]), "buyer_id": str(order["buyer_id"]),
        "recipient_id": str(order["buyer_id"]), "revision": 2,
        "required": True, "sample": sample, "simulated": True,
    }

    app = SimpleNamespace(state=SimpleNamespace(pool=None))
    dependencies = orders_dependencies.clients(app)
    client = dependencies["communications"]
    allocation = next(module for module in discover(ROOT / "services/orders/modules") if module.id == "L08.allocation")
    relay, _ = allocation.load("workers.py:outbox_relays")(app.state.pool, dependencies)
    destination = relay.clients["communications"]
    sent = []

    async def receive(request):
        assert request.headers["X-Request-ID"] == envelope.request_id
        sent.append((request.url.path, json.loads(request.content), request.headers["Authorization"]))
        return httpx.Response(403 if len(sent) == 1 else 200)

    await client.client.aclose()
    client.client = httpx.AsyncClient(base_url="http://communications", transport=httpx.MockTransport(receive))
    event = envelope.model_dump(mode="json")
    headers = {"Authorization": "Bearer synthetic-service-test", "X-Request-ID": envelope.request_id}
    inbox = "/internal/v1/inbox/events"
    try:
        denied = await client.request("POST", inbox, json=event, headers=headers)
        assert denied.status_code == 403
        retried = await client.request("POST", inbox, json=event, headers=headers)
        assert retried.status_code == 200
        delivered = await destination.request("POST", "/internal/v1/events", json=event, headers=headers)
        assert delivered.status_code == 200
        reservation = {"type": "orders.reservation-created.v1"}
        response = await destination.request("POST", "/internal/v1/events", json=reservation, headers=headers)
        assert response.status_code == 200
        assert sent == [
            ("/internal/v3/payment-events", event, headers["Authorization"]),
            ("/internal/v3/payment-events", event, headers["Authorization"]),
            ("/internal/v3/payment-events", event, headers["Authorization"]),
            (inbox, reservation, headers["Authorization"]),
        ]
    finally:
        for dependency in dependencies.values():
            await dependency.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("sample", [False, True])
async def test_payment_notice_routes_to_durable_receiver(sample, orders_namespaces):
    import httpx
    from bt_bulkheads import DependencyClient

    client = DependencyClient("communications", "http://communications")
    allocation = next(module for module in discover(ROOT / "services/orders/modules") if module.id == "L08.allocation")
    adapter = allocation.load("communications.py:InboxDestination")(client)
    sent = []
    headers = {"Authorization": "Bearer service-test"}
    data = {"order_id": "test-order", "buyer_id": "test-buyer", "revision": 3, "required": True, "sample": sample}
    event = {"id": "test-stable-notice-reference", "type": "orders.payment-action-required.v3", "data": data}
    expected = {"order_id": "test-order", "buyer_id": "test-buyer"}
    if sample:
        path = "/internal/v3/payment-events"
        expected["order_revision"] = 3
    else:
        path = "/internal/v1/inbox/events"
        expected.update(revision=3, sample=False)
    delivery = (path, {**event, "data": expected})

    async def receive(request):
        sent.append((request.url.path, json.loads(request.content)))
        assert request.headers["Authorization"] == headers["Authorization"]
        return httpx.Response(200)

    await client.client.aclose()
    client.client = httpx.AsyncClient(base_url="http://communications", transport=httpx.MockTransport(receive))
    try:
        for _ in range(2):
            result = await adapter.request("POST", "/internal/v1/events", json=event, headers=headers)
            assert result.status_code == 200
        assert event["data"] == data
        old_event = {"type": "orders.reservation-created.v1"}
        result = await adapter.request("POST", "/internal/v1/events", json=old_event, headers=headers)
        assert result.status_code == 200
        assert sent == [
            delivery,
            delivery,
            ("/internal/v1/inbox/events", old_event),
        ]
    finally:
        await client.aclose()
