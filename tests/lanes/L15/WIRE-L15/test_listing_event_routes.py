"""Exact outgoing listing payloads reach only their subscribed receiver."""

from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts.catalog.listings.invalidations import CatalogDestination, INVALIDATION_PATH, SOURCE_TYPES
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import EventEnvelope
from bt_events import OutboxRelay, enqueue
from bt_runtime import testing
from bt_runtime.modules import discover
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI
from fastapi.responses import JSONResponse
import httpx
import jwt
import pytest

from service_app.catalog_dependencies import COMMUNICATIONS_EVENT_CLIENTS
from service_app.listing_repository import emit
from test_wiring import MODULES, ROOT
from listing_event_producers import Producers

pytestmark = pytest.mark.asyncio
postgres = testing.database_access


@pytest.fixture(scope="module")
def signing():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def auth(key, subject, audience):
    now = datetime.now(timezone.utc)
    return {"Authorization": "Bearer " + jwt.encode(
        {"iss": "beirut-time-identity", "aud": audience, "sub": subject, "type": "service",
         "iat": now, "exp": now + timedelta(minutes=1)}, key, algorithm="RS256",
    )}


def module(service, identifier):
    path = MODULES if service == "catalog" else ROOT / "services" / service / "modules"
    if not path.is_dir():
        pytest.skip("The source and destination module trees are required for this handoff")
    return next(item for item in discover(path) if item.id == identifier)


class ReceiverStorage:
    def __init__(self):
        self.statements = []

    async def execute(self, statement, *args):
        self.statements.append((statement, args))

    async def fetchval(self, statement, *args):
        self.statements.append((statement, args))
        if "clock_timestamp" in statement:
            return datetime.now(timezone.utc)
        if "SELECT revision" in statement:
            return None
        return args[1] if "inbox" in statement else args[0]

    @asynccontextmanager
    async def acquire(self, **_kwargs):
        yield self

    @asynccontextmanager
    async def transaction(self, **_kwargs):
        yield self


@pytest.mark.parametrize(
    "kind,module_id,destination",
    [
        ("revised", "L03.seller-workspace", "communications-seller-workspace-v2"),
        ("published", "L22.saved-searches", "communications-saved-searches"),
        ("price", "L22.saved-watches", "communications-saved-watches"),
        ("withdrawn", "L22.saved-watches", "communications-listing-withdrawals"),
    ],
)
async def test_exact_listing_envelope_handoff(kind, module_id, destination, signing):
    tx = ReceiverStorage()
    now = datetime.now(timezone.utc)
    row = {
        "id": uuid4(), "physical_watch_id": uuid4(), "owner_subject_id": uuid4(),
        "organization_id": None, "revision": 3, "is_demo": False, "status": "published",
        "published_at": now, "facts": {"sale_mode": "fixed_price"},
    }
    request = SimpleNamespace(state=SimpleNamespace(request_id="listing-proof"))
    if kind == "price":
        sender = module("catalog", "L15.listing-revisions").load("routes.py:emit_price_change")
        await sender(tx, request, row)
    elif kind == "withdrawn":
        sender = module("catalog", "L13.withdrawal").load("routes.py:emit_withdrawn")
        await sender(tx, request, row, row["revision"])
    else:
        await emit(tx, request, row, kind)
    outgoing = [json.loads(args[2]) for _, args in tx.statements if args[1] == destination]
    assert len(outgoing) == 1
    event = outgoing[0]
    if kind == "published":
        assert event["data"]["watch_id"] == str(row["physical_watch_id"])
        assert event["time"] == event["data"]["published_at"]

    transport = AsyncMock()
    transport.timeout = 1
    clients = dict.fromkeys(("communications", "auction", *COMMUNICATIONS_EVENT_CLIENTS), transport)
    relay = module("catalog", "L03.listings").load("events.py:destinations")(SimpleNamespace(
        state=SimpleNamespace(catalog_clients=clients),
    ))
    await relay[destination].request("POST", "/internal/v1/events", json=event)
    path = transport.request.call_args.args[1]

    receiver = FastAPI()
    receiver.state.settings = SimpleNamespace(
        service_auth_public_key=signing.public_key(), auth_issuer="beirut-time-identity", service_name="communications",
    )
    receiver.state.pool = ReceiverStorage()
    observe = AsyncMock()
    receiver.state.saved_watches_runtime = SimpleNamespace(apply=observe)
    receiver.state.saved_search_catalog = SimpleNamespace(verify_handoff=AsyncMock(return_value=True))
    receiver.include_router(module("communications", module_id).load("events.py:router"))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=receiver), base_url="http://test") as client:
        headers = auth(signing, "catalog", "communications")
        accepted = await client.post(path, json=event, headers=headers)
        assert accepted.status_code == 200
        assert accepted.json() == {"accepted": True}
        assert (await client.post(path, json=event | {"type": "catalog.unknown.v1"}, headers=headers)).status_code == 403
        wrong = auth(signing, "orders", "communications")
        assert (await client.post(path, json=event | {"source": "orders"}, headers=wrong)).status_code == 403
        if kind == "revised":
            legacy = await client.post("/internal/v1/seller-workspace/events", json=event, headers=headers)
            assert legacy.status_code == 403
        if kind in {"price", "withdrawn"}:
            observe.assert_awaited_once()
            assert observe.call_args.args[2:4] == ("observe", str(row["id"]))
            assert observe.call_args.args[-2:] == (row["revision"], kind == "withdrawn")


async def test_new_delivery_failure_preserves_legacy_workspace(signing, monkeypatch):
    from service_app import catalog_dependencies

    paths = []

    async def respond(request):
        paths.append(request.url.path)
        status = 503 if request.url.path == "/internal/v1/saved-watches/price-events" else 200
        return httpx.Response(status)

    def dependency(name, url, **kwargs):
        return DependencyClient(name, url, transport=httpx.MockTransport(respond), **kwargs)

    monkeypatch.setattr(catalog_dependencies, "DependencyClient", dependency)
    app = SimpleNamespace(state=SimpleNamespace())
    relay = module("catalog", "L03.listings").load("events.py:destinations")(app)
    headers = auth(signing, "catalog", "communications")
    failed = relay["communications-saved-watches"]
    legacy = relay["communications-seller-workspace"]
    try:
        for _ in range(3):
            result = await failed.request("POST", "/internal/v1/events", headers=headers)
            assert isinstance(result, Unavailable) and result.reason == "upstream"
        result = await failed.request("POST", "/internal/v1/events", headers=headers)
        assert isinstance(result, Unavailable) and result.reason == "circuit_open"

        result = await legacy.request("POST", "/internal/v1/events", headers=headers)
        assert result.status_code == 200
        assert paths == ["/internal/v1/saved-watches/price-events"] * 3 + ["/internal/v1/seller-workspace/events"]
    finally:
        for client in app.state.catalog_clients.values():
            await client.aclose()


async def test_scoped_orders_invalidation_rechecks_current_source(signing, monkeypatch):
    if not (ROOT / "services/orders/runtime/service_app").is_dir():
        pytest.skip("The Orders producer is required for this handoff")
    producers = Producers(ROOT, module, monkeypatch, datetime.now(timezone.utc))
    await producers.orders("orders.fenced.v1")
    event = producers.event("orders.fenced.v1")
    watch = event["subject"]
    receiver = FastAPI()
    receiver.state.settings = SimpleNamespace(
        service_auth_public_key=signing.public_key(), auth_issuer="beirut-time-identity", service_name="catalog",
    )
    receiver.state.pool = ReceiverStorage()
    listing_module = module("catalog", "L15.listing-invalidations")
    recheck = listing_module.load("routes.py:recheck")
    upstream = AsyncMock(return_value={"watch_id": str(watch), "revision": 4})
    monkeypatch.setitem(recheck.__globals__, "upstream", upstream)
    receiver.include_router(listing_module.load("routes.py:router"))
    receiver.include_router(module("catalog", "L03.listings").load("moderation.py:router"))
    path = "/internal/v1/listing-invalidations/events"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=receiver), base_url="http://test") as client:
        headers = auth(signing, "orders", "catalog")
        relay = CatalogDestination(client, "orders")
        response = await relay.request("POST", "/internal/v1/events", json=event, headers=headers)
        assert response.json() == {"accepted": True}
        upstream.assert_awaited_once()
        assert upstream.call_args.args[1:] == ("orders", "GET", f"/v1/watches/{watch}/availability")
        assert receiver.state.pool.statements[-1][1] == ("orders", "watch", watch, 4)
        wrong = auth(signing, "auction", "catalog")
        assert (await client.post(path, json=event | {"source": "auction"}, headers=wrong)).status_code == 403
        unknown = event | {"type": "orders.unknown.v1"}
        assert (await client.post(path, json=unknown, headers=headers)).status_code == 403
        response = await relay.request("POST", "/internal/v1/events", json=unknown, headers=headers)
        assert response.status_code == 403


async def test_private_review_invalidation_waits_for_bound_current_authority(signing, monkeypatch):
    if not (ROOT / "services/eligibility/modules/private-review").is_dir():
        pytest.skip("The Eligibility producer is required for this handoff")

    async def public_error(_request, error):
        return JSONResponse({"code": error.code}, status_code=error.status)

    receiver = FastAPI(exception_handlers={PublicError: public_error})
    receiver.state.settings = SimpleNamespace(
        service_auth_public_key=signing.public_key(), auth_issuer="beirut-time-identity",
    )
    receiver.state.pool = ReceiverStorage()
    listing_module = module("catalog", "L15.listing-invalidations")
    scoped = AsyncMock(side_effect=PublicError("unavailable", "Source unavailable.", status=503))
    monkeypatch.setitem(listing_module.load("routes.py:scoped_revision").__globals__, "service_request", scoped)
    receiver.include_router(listing_module.load("routes.py:router"))
    producers = Producers(ROOT, module, monkeypatch, datetime.now(timezone.utc))
    await producers.eligibility()
    event = producers.event("eligibility.private-review-changed.v1")
    case_id = UUID(event["subject"])
    revision = event["data"]["revision"]
    path = "/internal/v1/listing-invalidations/events"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=receiver), base_url="http://test") as client:
        headers = auth(signing, "eligibility", "catalog")
        relay = CatalogDestination(client, "eligibility")
        unavailable = await relay.request("POST", "/internal/v1/events", json=event, headers=headers)
        assert unavailable.status_code == 503
        assert not any("INSERT INTO catalog_listing_invalidation_revisions" in statement
                       for statement, _ in receiver.state.pool.statements)
        scoped.side_effect = None
        scoped.return_value = {"case_id": str(uuid4()), "revision": revision}
        assert (await client.post(path, json=event, headers=headers)).status_code == 503
        scoped.return_value = {"case_id": str(case_id), "revision": revision}
        response = await relay.request("POST", "/internal/v1/events", json=event, headers=headers)
        assert response.json() == {"accepted": True}
        assert scoped.call_args.args[1:] == (
            "eligibility", "GET", f"/internal/v1/listing-invalidations/cases/{case_id}",
        )
        assert (await client.post(path, json=event | {"subject": str(uuid4())}, headers=headers)).status_code == 422
        assert (await client.post(path, json=event | {
            "type": "eligibility.decision-changed.v1",
        }, headers=headers)).status_code == 403
        assert (await client.post(path, json=event, headers=auth(signing, "orders", "catalog"))).status_code == 403


@pytest.mark.parametrize("availability, edit_pending, expected", [
    ("available", False, "available"), ("reserved", False, "unavailable"),
    ("fenced", False, "unavailable"), ("fenced", True, "unavailable"),
    ("editing", False, "unavailable"), ("editing", True, "unavailable"),
])
async def test_saved_watch_binds_current_orders_availability(
    availability, edit_pending, expected, monkeypatch, tmp_path,
):
    listing = uuid4()
    now = datetime.now(timezone.utc)
    read_watch = module("catalog", "L03.listings").load("saved_watches.py:watch")
    watch = uuid4()
    source = SimpleNamespace(
        id=listing, physical_watch_id=watch, is_demo=False, revision=3,
        registration=SimpleNamespace(sale_mode="fixed"),
        facts=SimpleNamespace(brand="Test Brand", model="Test Watch", price_minor=100, sale_mode="fixed_price"),
    )
    pool = SimpleNamespace(fetchrow=AsyncMock(return_value={
        "published_at": now, "updated_at": now, "status": "published", "is_hidden": False,
        "revision": 3, "is_demo": False, "edit_pending": edit_pending,
    }))
    if not (ROOT / "services/orders/runtime/service_app").is_dir():
        pytest.skip("The Orders availability response is required for this handoff")
    producers = Producers(ROOT, module, monkeypatch, now)
    producers.runtime("orders", "orders_kernel")
    orders_read = module("orders", "L08.allocation").load("routes.py:listing_availability")
    producers.tx.row.return_value = dict(
        id=watch, listing_id=listing, revision=4, is_demo=False, sale_mode="fixed", status=availability,
    )
    payload = await orders_read(listing, producers.request)
    upstream = AsyncMock(return_value=payload)
    monkeypatch.setitem(read_watch.__globals__, "upstream", upstream)
    monkeypatch.setitem(read_watch.__globals__, "current", AsyncMock(return_value=source))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    result = await read_watch(listing, request)
    assert (result["status"], result["edit_pending"]) == (expected, edit_pending or availability == "editing")
    upstream.assert_awaited_once_with(request, "orders", "GET", f"/v1/listings/{listing}/availability")

    if availability == "editing":
        watch_module = module("communications", "L22.saved-watches")
        watch_type = watch_module.load("store.py:Watch")
        store_type = watch_module.load("store.py:Store")
        native_type = watch_module.load("native.py:PersistentStore")
        owner, identifier = str(uuid4()), str(listing)
        deliver = Mock()
        provider = SimpleNamespace(
            authorize=lambda actor, recipient: actor == recipient == owner,
            watch=lambda _: watch_type(**result),
            deliver=deliver,
        )
        local = store_type(tmp_path / "guarded-edit.db", provider)
        try:
            provider.watch = lambda _: watch_type(**(result | {"status": "available", "edit_pending": False, "revision": 2}))
            local.save(owner, owner, identifier, dict(
                schema_version="communications.saved-watches.v1", operation_id="test-guarded-edit",
                expected_revision=0, saved=True, alerts=["price"],
            ))
            local.db.execute(
                """INSERT INTO l22_outbox VALUES(?,?,?,'price',3,1,?,NULL,0,0,0,'')""",
                ("test-price-notice", owner, identifier, now.isoformat()),
            )
            provider.watch = lambda _: watch_type(**result)
            native = native_type(local.db, provider)
            assert native.dispatch(now.isoformat())["pending"] == 1
            assert tuple(local.db.execute("SELECT notice_id, delivered, attempts FROM l22_outbox").fetchone()) == (
                "test-price-notice", 0, 0,
            )
            deliver.assert_not_called()

            upstream.return_value = payload | {"status": "available"}
            pool.fetchrow.return_value["edit_pending"] = False
            result = await read_watch(listing, request)
            assert native.dispatch(now.isoformat())["delivered"] == 1
            assert deliver.call_args.args[0]["notice_id"] == "test-price-notice"
        finally:
            local.close()


@pytest.mark.parametrize("status", ["scheduled", "live"])
async def test_saved_watch_can_first_save_a_fenced_auction(status, monkeypatch, tmp_path):
    listing, auction = uuid4(), uuid4()
    now = datetime.now(timezone.utc)
    end = now + timedelta(minutes=20)
    read_watch = module("catalog", "L03.listings").load("saved_watches.py:watch")
    source = SimpleNamespace(id=listing, revision=3, facts=SimpleNamespace(
        brand="Test Brand", model="Test Watch", price_minor=100, sale_mode="auction",
    ))
    pool = SimpleNamespace(fetchrow=AsyncMock(return_value={
        "published_at": now, "updated_at": now, "status": "published", "is_hidden": False,
        "revision": 3, "is_demo": False, "edit_pending": False,
    }))
    timing = SimpleNamespace(auction_id=auction, revision=5, scheduled_ends_at=end, current_ends_at=end)
    reads = SimpleNamespace(
        timing_batch=AsyncMock(return_value=({listing: timing}, set())),
    )
    snapshot = AsyncMock(return_value=SimpleNamespace(
        revision=5, accepted_sequence=0 if status == "scheduled" else 2,
        status=status, ends_at=end, scheduled_ends_at=end, mode="bidding",
    ))
    monkeypatch.setitem(read_watch.__globals__, "current", AsyncMock(return_value=source))
    monkeypatch.setitem(read_watch.__globals__, "discovery", lambda request: None)
    monkeypatch.setitem(read_watch.__globals__, "discovery_reads", lambda request, module: reads)
    monkeypatch.setitem(read_watch.__globals__, "watch_availability", AsyncMock(
        return_value=SimpleNamespace(status="fenced"),
    ))
    monkeypatch.setitem(read_watch.__globals__, "auction_snapshot", snapshot)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    result = await read_watch(listing, request)
    assert result["bid_sequence"] == snapshot.return_value.accepted_sequence
    assert result["scheduled_end"] == end.isoformat()
    snapshot.assert_awaited_once_with(request, auction, listing)

    saved_watches = module("communications", "L22.saved-watches")
    store_type = saved_watches.load("store.py:Store")
    watch_type = saved_watches.load("store.py:Watch")
    buyer = str(uuid4())
    provider = SimpleNamespace(
        authorize=lambda actor, owner: actor == owner == buyer,
        watch=lambda _watch_id: watch_type(**result),
    )
    store = store_type(tmp_path / "saved-watches.db", provider)
    try:
        command = {
            "schema_version": "communications.saved-watches.v1",
            "operation_id": "test-first-auction-save",
            "expected_revision": 0,
            "saved": True,
            "alerts": ["price", "ending"],
        }
        saved = store.save(buyer, buyer, str(listing), command)
        assert (saved["state"], saved["revision"], saved["source_revision"]) == ("saved", 1, 3)
        assert store.save(buyer, buyer, str(listing), command) == saved
        record = store.record(buyer, buyer, str(listing))
        assert record["saved"] and record["alerts"] == ["price", "ending"]
    finally:
        store.close()

    snapshot.return_value.mode = "cancelled"
    result = await read_watch(listing, request)
    assert result["status"] == "unavailable" and result["cancelled"]


async def test_generic_order_revision_does_not_require_commitment_quote(monkeypatch):
    identifier = uuid4()
    listing_module = module("catalog", "L15.listing-invalidations")
    recheck = listing_module.load("routes.py:recheck")
    fetch = AsyncMock(return_value={
        "order_id": str(identifier), "watch_id": str(uuid4()), "listing_id": str(uuid4()), "revision": 7,
    })
    monkeypatch.setitem(recheck.__globals__, "service_request", fetch)
    data = recheck.__globals__["Allocation"](resource_id=identifier, revision=6)
    assert await recheck(None, "orders", "order", str(identifier), data) == 7
    fetch.assert_awaited_once_with(
        None, "orders", "GET", f"/internal/v1/listing-invalidations/orders/{identifier}",
    )


@pytest.mark.parametrize("sort,status,require_handoff,handoff_state,expected", [
    ("newest", "available", False, "missing", True),
    ("newest", "available", True, "missing", None),
    ("newest", "available", True, "conflicting", None),
    ("newest", "available", True, "exact", True),
    ("newest", "reserved", False, "missing", False),
    ("newest", "fenced", False, "missing", False),
    ("newest", None, False, "missing", None),
    ("ending_soon", "available", False, "missing", False),
])
async def test_saved_search_checks_publication_facts_and_current_availability(
    sort, status, require_handoff, handoff_state, expected, monkeypatch,
):
    from bt_contracts.comms.saved_searches.models import Criteria, Publication

    match = module("catalog", "L03.listings").load("saved_searches.py:match")
    globals_ = match.__globals__
    discovery = module("catalog", "L04.discovery")
    monkeypatch.setitem(globals_, "discovery", lambda _request: discovery)
    now = datetime.now(timezone.utc)
    listing, watch = uuid4(), uuid4()
    publication = Publication(occurrence_id=uuid4(), listing_id=listing, watch_id=watch, revision=3, published_at=now)
    monkeypatch.setitem(globals_, "current", AsyncMock(return_value=SimpleNamespace(
        id=listing, physical_watch_id=watch, revision=3, published_at=now, is_demo=False,
        organization_id=None, seller_type="private", facts=SimpleNamespace(sale_mode="fixed_price"),
    )))
    availability = AsyncMock(return_value=SimpleNamespace(status=status) if status else None)
    timing = AsyncMock()
    monkeypatch.setitem(globals_, "discovery_reads", lambda _request, _module: SimpleNamespace(
        availability=availability, timing_batch=timing,
    ))

    class FixedPricePublication(ReceiverStorage):
        async def fetchrow(self, _statement, *_args):
            return {"status": "published", "updated_at": now, "edit_pending": False}

        async def fetch(self, _statement, _terms):
            return []

        async def fetchval(self, statement, *args):
            if "FROM outbox" in statement:
                assert "(envelope->'data')-'published_at'=($2::jsonb)-'published_at'" in statement
                assert args[0] == str(publication.occurrence_id)
                retained = publication.model_dump(mode="json")
                if handoff_state == "missing":
                    return False
                if handoff_state == "conflicting":
                    retained["watch_id"] = str(uuid4())
                return json.loads(args[1]) == retained
            assert "AS publication_facts WHERE" in statement
            # The retained publication is fixed-price, even if a later edit changes its sale mode.
            return "facts->>'sale_mode'='auction'" not in statement

    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=FixedPricePublication())))
    body = globals_["MatchRequest"](
        publication=publication, criteria=Criteria(sort=sort), semantics_revision=globals_["SEMANTICS"],
        require_handoff=require_handoff,
    )
    if expected is None:
        with pytest.raises(PublicError) as error:
            await match(body, request)
        assert error.value.status == 503
    else:
        result = await match(body, request)
        assert result.currently_public and result.matches is expected
    assert availability.await_count == int(sort == "newest" and (not require_handoff or handoff_state == "exact"))
    timing.assert_not_awaited()


@pytest.mark.parametrize("outcome", ["published", "withdrawn"])
async def test_saved_search_retries_the_same_publication_after_withdrawal(outcome, monkeypatch):
    from bt_contracts.comms.saved_searches.models import Criteria, Publication

    match = module("catalog", "L03.listings").load("saved_searches.py:match")
    bindings = match.__globals__
    now = datetime.now(timezone.utc)
    publication = Publication(
        occurrence_id=uuid4(), listing_id=uuid4(), watch_id=uuid4(), revision=3, published_at=now,
    )
    source = SimpleNamespace(
        id=publication.listing_id, physical_watch_id=publication.watch_id, revision=3,
        published_at=now, is_demo=False,
    )
    current = AsyncMock(return_value=source if outcome == "published" else None)
    monkeypatch.setitem(bindings, "current", current)
    monkeypatch.setitem(bindings, "discovery", lambda _request: module("catalog", "L04.discovery"))
    monkeypatch.setitem(bindings, "currently_searchable", AsyncMock(return_value=True))

    class Listing(ReceiverStorage):
        status = "withdrawal_pending"

        async def fetchrow(self, _statement, *args):
            assert args == (publication.listing_id, publication.watch_id, now, False, 3)
            return {"status": self.status, "updated_at": now, "edit_pending": False}

        async def fetch(self, _statement, *_args):
            return []

        async def fetchval(self, statement, *_args):
            assert "AS publication_facts WHERE" in statement
            return True

    pool = Listing()
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    body = bindings["MatchRequest"](
        publication=publication, criteria=Criteria(sort="newest"), semantics_revision=bindings["SEMANTICS"],
    )
    with pytest.raises(PublicError) as error:
        await match(body, request)
    assert error.value.status == 503
    current.assert_not_awaited()

    pool.status = outcome
    result = await match(body, request)
    assert result.occurrence_id == publication.occurrence_id
    assert result.matches is result.currently_public is (outcome == "published")

    # A denial can restore the row between the public read and the final check.
    pool.status = "published"
    pool.fetchrow = AsyncMock(side_effect=[
        {"status": "published", "edit_pending": False, "updated_at": now},
        {"status": "published", "edit_pending": False, "updated_at": now + timedelta(seconds=1)},
    ])
    current.return_value = None
    with pytest.raises(PublicError) as error:
        await match(body, request)
    assert error.value.status == 503


@pytest.mark.parametrize("source,event_type", [(source, kind) for source, kinds in SOURCE_TYPES.items() for kind in kinds])
async def test_catalog_destination_routes_only_the_registered_source_and_type(source, event_type):
    transport = AsyncMock()
    transport.timeout = 1
    relay = CatalogDestination(transport, source)
    legacy = "/internal/v1/events"
    for envelope_source, kind, expected in [
        (source, event_type, INVALIDATION_PATH),
        ("trust", event_type, legacy),
        (source, [event_type], legacy),
        (source, "trust.moderation.decided.v1", legacy),
        (source, "eligibility.decision-changed.v1", legacy),
    ]:
        event = {"source": envelope_source, "type": kind}
        await relay.request("POST", legacy, json=event)
        transport.request.assert_awaited_with("POST", expected, json=event)


async def test_business_invalidation_requires_matching_current_facts(monkeypatch):
    recheck = module("catalog", "L15.listing-invalidations").load("routes.py:recheck")
    bindings = recheck.__globals__
    identifier = uuid4()
    upstream = AsyncMock(return_value={
        "id": str(identifier), "kind": "dealer", "sample": False, "state": "revoked", "revision": 2,
    })
    monkeypatch.setitem(bindings, "upstream", upstream)
    onboarded = bindings["BusinessOnboarded"](business_id=identifier, kind="dealer", sample=True, revision=1)
    status = bindings["BusinessStatus"](business_id=identifier, state="active", revision=2)
    for data in (onboarded, status):
        with pytest.raises(PublicError, match="invalidation_pending"):
            await recheck(None, "identity", "business", str(identifier), data)
    upstream.return_value.update(sample=True, revision=3)
    for data in (onboarded, status):
        assert await recheck(None, "identity", "business", str(identifier), data) == 3


async def test_catalog_relay_retries_refused_row_on_scoped_registration(postgres, signing, monkeypatch):
    from bt_runtime.app.db import create_pool, unit_of_work

    if not (ROOT / "services/identity/runtime").is_dir():
        pytest.skip("The Identity producer is required for this handoff")
    producers = Producers(ROOT, module, monkeypatch, datetime.now(timezone.utc))
    await producers.identity("identity.private-seller-reviewed.v1")
    event = EventEnvelope.model_validate(producers.event("identity.private-seller-reviewed.v1"))
    _, key, _, facts = current_invalidation(event.model_dump(mode="json"))
    invalidations = module("catalog", "L15.listing-invalidations")
    monkeypatch.setitem(
        invalidations.load("routes.py:scoped_revision").__globals__,
        "service_request", AsyncMock(return_value=facts),
    )
    receiver = FastAPI()
    receiver.state.settings = SimpleNamespace(
        service_auth_public_key=signing.public_key(), auth_issuer="beirut-time-identity",
        service_name="catalog",
    )
    receiver.include_router(invalidations.load("routes.py:router"))
    receiver.include_router(module("catalog", "L03.listings").load("moderation.py:router"))
    pool = await create_pool(postgres.runtime_url)
    receiver.state.pool = pool
    statuses = []

    async def record_status(response):
        statuses.append(response.status_code)

    try:
        async with unit_of_work(pool) as tx:
            await enqueue(tx, event, ["catalog", "communications-private-review"])
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=receiver), base_url="http://test",
            event_hooks={"response": [record_status]},
        ) as client:
            client.timeout = 1

            def headers(destination):
                return auth(signing, "identity", destination)

            assert await OutboxRelay(pool, {"catalog": client}, headers=headers).tick() == 0
            row = await pool.fetchrow("SELECT * FROM outbox WHERE destination='catalog'")
            assert row["attempts"] == 1 and row["delivered_at"] is None
            await pool.execute("UPDATE outbox SET available_at=now() WHERE id=$1", row["id"])

            relay = OutboxRelay(pool, {"catalog": CatalogDestination(client, "identity")}, headers=headers)
            assert await relay.tick() == 1
            assert statuses == [403, 200]
            delivered = await pool.fetchrow("SELECT * FROM outbox WHERE id=$1", row["id"])
            assert delivered["event_id"] == event.id and delivered["delivered_at"] is not None
            inbox = await pool.fetchrow("SELECT * FROM outbox WHERE destination='communications-private-review'")
            assert inbox["event_id"] == event.id and inbox["attempts"] == 0
            assert await pool.fetchval(
                """SELECT revision FROM catalog_listing_invalidation_revisions
                WHERE source='identity' AND revision_stream='private-review' AND resource_key=$1""", key,
            ) == facts["revision"]
    finally:
        await pool.close()


def current_invalidation(event):
    source, event_type, resource = event["source"], event["type"], event["subject"]
    payload = event["data"]
    revision = payload["revision"] + 1
    prefix = "/internal/v1/listing-invalidations"
    if source == "auction":
        stream, key, path = "auction", resource, f"/v1/auctions/{resource}"
        current = payload | {"revision": revision}
    elif event_type in {"orders.watch-registered.v1", "orders.fenced.v1"}:
        stream, key, path = "watch", resource, f"/v1/watches/{resource}/availability"
        current = {"watch_id": resource, "listing_id": str(uuid4()), "revision": revision}
    elif source == "orders":
        stream, key, path = "order", resource, f"{prefix}/orders/{resource}"
        current = {"order_id": resource, "watch_id": payload.get("watch_id", str(uuid4())),
                   "listing_id": payload.get("listing_id", str(uuid4())), "revision": revision}
    elif event_type == "identity.private-seller-reviewed.v1":
        review = payload["review_id"]
        stream, key = "private-review", f"{resource}:{review}"
        path = f"{prefix}/subjects/{resource}/reviews/{review}"
        current = {field: payload[field] for field in ("review_id", "application_id", "application_revision")}
        current.update(subject_id=resource, revision=revision)
    elif event_type == "identity.membership-changed.v1":
        business = payload["business_id"]
        stream, key = "membership", f"{resource}:{business}"
        path = f"{prefix}/businesses/{business}/members/{resource}"
        current = {"subject_id": resource, "business_id": business, "revision": revision}
    else:
        stream, key, path = "business", resource, f"/v1/businesses/{resource}"
        current = {"id": resource, "kind": "dealer", "sample": payload.get("sample", False), "revision": revision}
    return stream, key, path, current


@pytest.mark.parametrize("event_type", sorted(SOURCE_TYPES["auction"] | SOURCE_TYPES["orders"] | SOURCE_TYPES["identity"]))
async def test_invalidation_contract_accepts_source_envelope_through_adapter(event_type, signing, monkeypatch):
    source = event_type.split(".")[0]
    if not (ROOT / "services" / source / "runtime").is_dir():
        pytest.skip("The source runtime is required for this handoff")
    producers = Producers(ROOT, module, monkeypatch, datetime.now(timezone.utc))
    await getattr(producers, source)(event_type)
    event = producers.event(event_type)
    stream, key, read_path, current = current_invalidation(event)

    async def public_error(_request, error):
        return JSONResponse({"code": error.code}, status_code=error.status)

    receiver = FastAPI(exception_handlers={PublicError: public_error})
    receiver.state.settings = SimpleNamespace(
        service_auth_public_key=signing.public_key(), auth_issuer="beirut-time-identity", service_name="catalog",
    )
    receiver.state.modules = [module("catalog", "L04.discovery")]
    receiver.state.pool = ReceiverStorage()
    invalidations = module("catalog", "L15.listing-invalidations")
    bindings = invalidations.load("routes.py:recheck").__globals__
    scoped = AsyncMock(return_value=current)
    public = AsyncMock(return_value=current)
    if event_type == "orders.commitment-expired.v3":
        public.return_value = {field: current[field] for field in ("watch_id", "listing_id", "revision")}
    monkeypatch.setitem(bindings, "upstream", public)
    monkeypatch.setitem(bindings, "service_request", scoped)
    receiver.include_router(invalidations.load("routes.py:router"))
    receiver.include_router(module("catalog", "L03.listings").load("moderation.py:router"))

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=receiver), base_url="http://test") as client:
        headers = auth(signing, source, "catalog")
        relay = CatalogDestination(client, source)
        legacy = "/internal/v1/events"
        accepted = await relay.request("POST", legacy, json=event, headers=headers)
        assert accepted.status_code == 200, accepted.text
        assert accepted.json() == {"accepted": True}
        read = public if read_path.startswith("/v1/") else scoped
        assert read.call_args.args[1:] == (source, "GET", read_path)
        assert receiver.state.pool.statements[-1][1] == (source, stream, key, current["revision"])

        wrong = auth(signing, "trust", "catalog")
        unknown = event | {"type": source + ".unknown.v1"}
        assert (await client.post(INVALIDATION_PATH, json=event | {"source": "trust"}, headers=wrong)).status_code == 403
        assert (await client.post(INVALIDATION_PATH, json=event, headers=wrong)).status_code == 403
        assert (await client.post(INVALIDATION_PATH, json=unknown, headers=headers)).status_code == 403
        assert (await client.post(legacy, json=event, headers=headers)).status_code == 403
        unbound = event | {"subject": str(uuid4())}
        assert (await client.post(INVALIDATION_PATH, json=unbound, headers=headers)).status_code == 422
        extra = event | {"data": event["data"] | {"unexpected": True}}
        assert (await client.post(INVALIDATION_PATH, json=extra, headers=headers)).status_code == 422

        numeric_flags = {
            "orders.commitment-expired.v3": {"automatic_relist": 0, "automatic_runner_up": 0},
            "identity.membership-changed.v1": {"revoke_sessions": 1},
        }
        for field, value in numeric_flags.get(event_type, {}).items():
            numeric = event | {"data": event["data"] | {field: value}}
            assert (await client.post(INVALIDATION_PATH, json=numeric, headers=headers)).status_code == 422


@pytest.mark.parametrize("outcome,next_action,hours", [
    ("release", "none", None), ("hold", "operator_reconciliation", 24),
])
async def test_unpaid_expiry_rechecks_bound_order_without_quote(outcome, next_action, hours, monkeypatch):
    order, watch, listing = uuid4(), uuid4(), uuid4()
    listing_module = module("catalog", "L15.listing-invalidations")
    recheck = listing_module.load("routes.py:recheck")
    availability = AsyncMock(return_value={"watch_id": str(watch), "listing_id": str(listing), "revision": 6})
    current = AsyncMock(return_value={
        "order_id": str(order), "watch_id": str(watch), "listing_id": str(listing), "revision": 9,
    })
    monkeypatch.setitem(recheck.__globals__, "upstream", availability)
    monkeypatch.setitem(recheck.__globals__, "service_request", current)
    data = recheck.__globals__["Expiry"].model_validate(dict(
        order_id=order, watch_id=watch, listing_id=listing, revision=8, watch_revision=5,
        outcome=outcome, automatic_relist=False, automatic_runner_up=False,
        next_action=next_action, follow_up_hours=hours,
    ))
    assert await recheck(None, "orders", "order", str(order), data) == 9
    current.assert_awaited_once_with(None, "orders", "GET", f"/internal/v1/listing-invalidations/orders/{order}")
    current.return_value["watch_id"] = str(uuid4())
    with pytest.raises(PublicError, match="invalidation_pending"):
        await recheck(None, "orders", "order", str(order), data)


@pytest.mark.parametrize("status", ["withdrawal_pending", "withdrawn"])
async def test_saved_watch_distinguishes_pending_from_completed_withdrawal(status):
    listing = uuid4()
    now = datetime.now(timezone.utc)
    read_watch = module("catalog", "L03.listings").load("saved_watches.py:watch")
    pool = SimpleNamespace(fetchrow=AsyncMock(return_value={
        "published_at": now, "updated_at": now, "status": status, "is_hidden": False,
        "revision": 3, "is_demo": False, "edit_pending": False,
    }))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    result = await read_watch(listing, request)
    assert result["status"] == "unavailable"
    assert result["withdrawal_pending"] is (status == "withdrawal_pending")
    assert result["withdrawn"] is (status == "withdrawn")


async def test_saved_watch_retries_when_withdrawal_starts_during_orders_read(monkeypatch):
    listing = uuid4()
    now = datetime.now(timezone.utc)
    read_watch = module("catalog", "L03.listings").load("saved_watches.py:watch")
    row = {
        "published_at": now, "updated_at": now, "status": "published", "is_hidden": False,
        "revision": 3, "is_demo": False, "edit_pending": False,
    }
    pool = SimpleNamespace(fetchrow=AsyncMock(side_effect=[
        row, row | {"status": "withdrawal_pending"},
    ]))
    source = SimpleNamespace(id=listing, revision=3, facts=SimpleNamespace(sale_mode="fixed_price"))
    monkeypatch.setitem(read_watch.__globals__, "current", AsyncMock(return_value=source))
    availability = AsyncMock(return_value=SimpleNamespace(status="available"))
    monkeypatch.setitem(read_watch.__globals__, "watch_availability", availability)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    with pytest.raises(PublicError) as error:
        await read_watch(listing, request)
    assert error.value.status == 503
    availability.assert_awaited_once()


async def test_saved_search_auction_retries_original_publication_until_searchable(monkeypatch):
    listing = uuid4()
    check = module("catalog", "L03.listings").load("saved_searches.py:currently_searchable")
    discovery = module("catalog", "L04.discovery")
    timing = AsyncMock(side_effect=[
        ({}, {listing}),
        ({listing: SimpleNamespace(status="scheduled")}, set()),
        ({listing: SimpleNamespace(status="ended")}, set()),
    ])
    reads = SimpleNamespace(
        timing_batch=timing, availability=AsyncMock(return_value=SimpleNamespace(status="fenced")),
    )
    monkeypatch.setitem(check.__globals__, "discovery_reads", lambda _request, _module: reads)
    source = SimpleNamespace(
        id=listing, organization_id=None, seller_type="private", facts=SimpleNamespace(sale_mode="auction"),
    )

    with pytest.raises(PublicError) as error:
        await check(None, discovery, source, "newest")
    assert error.value.status == 503
    assert await check(None, discovery, source, "newest") is True
    assert await check(None, discovery, source, "newest") is False


@pytest.mark.parametrize("first_read_pending", [True, False])
async def test_saved_search_retries_until_auction_edit_restores_fence(monkeypatch, first_read_pending):
    from bt_contracts.comms.saved_searches.models import Criteria, Publication

    match = module("catalog", "L03.listings").load("saved_searches.py:match")
    bindings = match.__globals__
    discovery = module("catalog", "L04.discovery")
    now = datetime.now(timezone.utc)
    publication = Publication(
        occurrence_id=uuid4(), listing_id=uuid4(), watch_id=uuid4(), revision=3, published_at=now,
    )
    source = SimpleNamespace(
        id=publication.listing_id, physical_watch_id=publication.watch_id, revision=4, published_at=now,
        is_demo=False, organization_id=None, seller_type="private", facts=SimpleNamespace(sale_mode="auction"),
    )
    availability = AsyncMock(return_value=SimpleNamespace(status="available"))
    reads = SimpleNamespace(
        availability=availability,
        timing_batch=AsyncMock(return_value=({source.id: SimpleNamespace(status="live")}, set())),
    )
    monkeypatch.setitem(bindings, "current", AsyncMock(return_value=source))
    monkeypatch.setitem(bindings, "discovery", lambda _request: discovery)
    monkeypatch.setitem(bindings, "discovery_reads", lambda _request, _module: reads)
    settled = {"status": "published", "updated_at": now, "revision": 4, "edit_pending": False}
    pending = settled | {"edit_pending": True}

    class AuctionPublication(ReceiverStorage):
        fetchrow = AsyncMock(side_effect=[pending] if first_read_pending else [settled, pending])
        fetch = AsyncMock(return_value=[])
        fetchval = AsyncMock(return_value=True)

    pool = AuctionPublication()
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    body = bindings["MatchRequest"](
        publication=publication, criteria=Criteria(sort="newest"), semantics_revision=bindings["SEMANTICS"],
    )
    with pytest.raises(PublicError) as error:
        await match(body, request)
    assert error.value.status == 503
    assert availability.await_count == (0 if first_read_pending else 1)

    pool.fetchrow = AsyncMock(return_value=settled)
    availability.return_value = SimpleNamespace(status="fenced")
    result = await match(body, request)
    assert result.matches and result.currently_public
    assert result.occurrence_id == publication.occurrence_id


async def test_catalog_price_history_returns_complete_bounded_windows():
    read = module("catalog", "L03.listings").load("saved_watches.py:price_activity")
    listing = uuid4()
    events = [
        EventEnvelope(
            type="catalog.listing.price-changed.v1", source="catalog", subject=str(listing),
            request_id="test-price-history", data={"listing_id": str(listing), "revision": revision},
        )
        for revision in range(2, 203)
    ]

    class History(ReceiverStorage):
        async def fetchrow(self, _statement, _listing):
            return {"revision": 203, "is_demo": False}

        async def fetch(self, _statement, subject, after, through, limit):
            assert subject == str(listing) and limit == 201
            return [{"envelope": event.model_dump_json()} for event in events
                    if after < event.data["revision"] <= through][:limit]

    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=History())))
    window = read.__globals__["Window"]
    first = await read(listing, window(after=1, through=203, limit=200), request)
    assert first["price_through_revision"] == 201
    assert [item["event_id"] for item in first["items"]] == [str(event.id) for event in events[:200]]
    second = await read(listing, window(after=201, through=203, limit=200), request)
    assert second["price_through_revision"] == 203
    assert [item["event_id"] for item in second["items"]] == [str(events[-1].id)]


async def test_targeted_publication_verifies_original_catalog_occurrence(postgres, signing):
    from bt_runtime.app.db import create_pool

    receiver = FastAPI()
    receiver.state.settings = SimpleNamespace(
        service_auth_public_key=signing.public_key(), auth_issuer="beirut-time-identity",
    )
    receiver.include_router(module("catalog", "L03.listings").load("saved_searches.py:router"))
    pool = await create_pool(postgres.runtime_url)
    receiver.state.pool = pool
    try:
        async with pool.acquire() as tx, tx.transaction():
            row = await tx.fetchrow(
                """INSERT INTO catalog_listings (
                    id, physical_watch_id, owner_subject_id, seller_type, seller_label,
                    revision, status, published_at, facts, registration, fee_snapshot,
                    rules_version, cover_id, photo_ids
                ) VALUES ($1,$2,$3,'private','Test seller',3,'published',now(),'{"sale_mode":"fixed_price"}',
                    '{}','{}','test-rules',$4,ARRAY[$4]::uuid[])
                RETURNING *""", uuid4(), uuid4(), uuid4(), uuid4(),
            )
            await emit(tx, SimpleNamespace(state=SimpleNamespace(request_id="test-publication")), row, "published")
            handoff = await tx.fetchval(
                "SELECT envelope->'data' FROM outbox WHERE destination='communications-saved-searches'",
            )
            published = json.loads(handoff)
            await tx.execute("UPDATE catalog_listings SET revision=4 WHERE id=$1", row["id"])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=receiver), base_url="http://test") as client:
            headers = auth(signing, "communications", "catalog")
            handoff_path = "/internal/v1/saved-searches/verify-handoff"
            offset_time = row["published_at"].astimezone(timezone(timedelta(hours=3)))
            equivalent = published | {"published_at": offset_time.isoformat()}
            response = await client.post(handoff_path, json=equivalent, headers=headers)
            assert response.status_code == 200 and response.json() is True
            for altered in ({"occurrence_id": str(uuid4())}, {"revision": 4}):
                response = await client.post(handoff_path, json=equivalent | altered, headers=headers)
                assert response.status_code == 200 and response.json() is False
            await pool.execute("DELETE FROM outbox WHERE destination='communications-saved-searches'")
            path = "/internal/v1/saved-searches/verify-publication"
            response = await client.post(path, json=published, headers=headers)
            assert response.status_code == 200 and response.json() is True
            for field, value in (("occurrence_id", str(uuid4())), ("revision", 4)):
                response = await client.post(path, json=published | {field: value}, headers=headers)
                assert response.status_code == 200 and response.json() is False
            response = await client.post(path, json=published, headers=auth(signing, "orders", "catalog"))
            assert response.status_code == 403
    finally:
        await pool.close()


async def test_communications_providers_require_signing_for_scoped_catalog_reads(signing, monkeypatch):
    from cryptography.hazmat.primitives import serialization

    from bt_contracts.comms.saved_searches.models import PublicationHandoff

    issuer = "beirut-time-identity"
    now = datetime.now(timezone.utc)
    publication = PublicationHandoff(
        occurrence_id=uuid4(), listing_id=uuid4(), watch_id=uuid4(),
        revision=3, published_at=now, sample=False,
    )
    catalog = FastAPI()
    watch_state = AsyncMock(return_value={
        "revision": 3, "status": "withdrawn", "is_hidden": False, "updated_at": now,
        "published_at": now - timedelta(minutes=1), "is_demo": False, "edit_pending": False,
    })
    verify = AsyncMock(return_value=True)
    catalog.state.settings = SimpleNamespace(service_auth_public_key=signing.public_key(), auth_issuer=issuer)
    catalog.state.pool = SimpleNamespace(fetchrow=watch_state, fetchval=verify)
    listings = module("catalog", "L03.listings")
    catalog.include_router(listings.load("saved_watches.py:router"))
    catalog.include_router(listings.load("saved_searches.py:router"))

    watch_module = module("communications", "L22.saved-watches")
    watch_failure = watch_module.load("store.py:Failure")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=catalog), base_url="http://test") as client:
        watch_provider = watch_module.load("native.py:Catalog")(None, client, None, catalog.state.settings, None)
        search_provider = module("communications", "L22.saved-searches").load("handoff.py:Catalog")(client, issuer, None)
        monkeypatch.delenv("BT_SERVICE_AUTH_PRIVATE_KEY", raising=False)

        with pytest.raises(watch_failure, match="unavailable"):
            await watch_provider.current_watch(str(publication.listing_id))
        with pytest.raises(PublicError) as error:
            await search_provider.verify_handoff(publication)
        assert error.value.status == 503
        watch_state.assert_not_awaited()
        verify.assert_not_awaited()

        key = signing.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
        )
        monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", key.decode())
        watch = await watch_provider.current_watch(str(publication.listing_id))
        assert watch.withdrawn and watch.revision == publication.revision
        assert await search_provider.verify_handoff(publication) is True
        verify.assert_awaited_once()

        wrong_audience = auth(signing, "communications", "communications")
        path = f"/internal/v1/saved-watches/{publication.listing_id}"
        assert (await client.get(path, headers=wrong_audience)).status_code == 401
        assert (await client.post(
            "/internal/v1/saved-searches/verify-handoff",
            json=publication.model_dump(mode="json"),
            headers=auth(signing, "orders", "catalog"),
        )).status_code == 403


async def test_saved_search_batch_shares_current_authority_and_preserves_order(signing, monkeypatch):
    from bt_contracts.comms.saved_searches.models import Criteria, Publication

    listings = module("catalog", "L03.listings")
    batch = listings.load("saved_searches.py:match_batch")
    scope = batch.__globals__
    now = datetime.now(timezone.utc)
    occurrence = Publication(
        occurrence_id=uuid4(), listing_id=uuid4(), watch_id=uuid4(), revision=3, published_at=now,
    )
    source = SimpleNamespace(
        physical_watch_id=occurrence.watch_id, revision=3, published_at=now, is_demo=False,
    )
    authority = AsyncMock(return_value=True)
    handoff = AsyncMock(return_value=True)
    monkeypatch.setitem(scope, "current", AsyncMock(return_value=source))
    monkeypatch.setitem(scope, "discovery", lambda _request: None)
    monkeypatch.setitem(scope, "currently_searchable", authority)
    monkeypatch.setitem(scope, "retained_handoff", handoff)
    monkeypatch.setitem(scope, "publication_state", AsyncMock(return_value={
        "status": "published", "edit_pending": False,
    }))
    monkeypatch.setitem(scope, "matches_publication", AsyncMock(side_effect=[False, True] * 5))

    receiver = FastAPI()
    receiver.state.settings = SimpleNamespace(
        service_auth_public_key=signing.public_key(), auth_issuer="beirut-time-identity",
    )
    receiver.state.pool = ReceiverStorage()
    receiver.include_router(listings.load("saved_searches.py:router"))
    searches = [
        {"criteria": Criteria(q=f"test {index}").model_dump(mode="json"),
         "semantics_revision": scope["SEMANTICS"]}
        for index in range(10)
    ]
    body = {
        "publication": occurrence.model_dump(mode="json"), "searches": searches, "require_handoff": True,
    }
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=receiver), base_url="http://test") as client:
        path = "/internal/v1/saved-searches/match-batch"
        headers = auth(signing, "communications", "catalog")
        response = await client.post(path, json=body, headers=headers)
        assert response.status_code == 200
        assert [item["matches"] for item in response.json()] == [False, True] * 5
        assert all(item["occurrence_id"] == str(occurrence.occurrence_id) for item in response.json())
        assert (await client.post(path, json=body | {"searches": searches + searches}, headers=headers)).status_code == 422
        wrong = auth(signing, "orders", "catalog")
        assert (await client.post(path, json=body, headers=wrong)).status_code == 403
    handoff.assert_awaited_once()
    authority.assert_awaited_once()
