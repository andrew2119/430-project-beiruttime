"""The demo-only call that gives one Lab story run's buyer the draft step 27 asks for.

A story started with the Lab button has its own buyer. Step 26 saves that buyer's design and step 27 sends the
one unsent draft labelled "Sample watch for the Lab walk", but only the shared demo set's buyer ever got one.
"""

import json
from datetime import datetime, timezone
from uuid import uuid4

import asyncpg
import httpx
import pytest
import pytest_asyncio

from bt_bulkheads import DependencyClient
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

LABEL = "Sample watch for the Lab walk"
BASE, CALIBER = "Sample Cedar-39 base", "Sample automatic caliber"
RUN, OTHER = "run-0a1b2c3d", "run-9f8e7d6c"
TABLES = ("l08_request_drafts", "l08_retired_drafts", "l08_draft_audit")


def path(run):
    return f"/v1/demo-runs/{run}/request-draft"


async def counts(owner):
    return {table: await owner.fetchval(f"SELECT count(*) FROM {table}") for table in TABLES}


async def save_design(owner, buyer, brand):
    """A saved design as the Personalize page leaves it: the buyer's choices at the demo brand."""
    color = uuid4()
    await owner.execute(
        "INSERT INTO l10_options(brand_id,kind,option_id,revision,definition,created_by) VALUES($1,'color',$2,1,$3::jsonb,$4)",
        brand, color, json.dumps({"component": "case", "label": {"en": "Sample case", "ar": "عينة"}, "base_models": [BASE],
                                  "calibers": [CALIBER], "available": True, "details": {}}), uuid4())
    configuration = uuid4()
    await owner.execute(
        "INSERT INTO l10_configurations(id,owner_id,brand_id,base_model,caliber,revision,updated_at) VALUES($1,$2,$3,$4,$5,1,$6)",
        configuration, buyer, brand, BASE, CALIBER, datetime.now(timezone.utc))
    await owner.execute(
        "INSERT INTO l10_selections(configuration_id,kind,component,brand_id,option_id,option_revision)"
        " VALUES($1,'color','case',$2,$3,1)", configuration, brand, color)
    return configuration


@pytest_asyncio.fixture
async def world(database_access, monkeypatch):
    monkeypatch.setenv("BT_ENVIRONMENT", "demo")
    accounts = {item.role: item for item in demo_seed.run_accounts(RUN) if item.role in ("buyer", "rival")}
    tokens = {f"Bearer {name}": account for name, account in accounts.items()}
    other = next(item for item in demo_seed.run_accounts(OTHER) if item.role == "buyer")
    tokens["Bearer other-run"] = other

    def identity(request):
        who = tokens.get(request.headers.get("Authorization"))
        if who is None:
            return httpx.Response(401)
        return httpx.Response(200, json={
            "actor": {"subject_id": str(who.id), "session_id": "proof", "organization_id": None},
            "roles": ["buyer"], "permissions": [], "organizations": [], "organization_grants": []})

    app = create_app(Settings(database_url=database_access.runtime_url, service_name="catalog"))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    elsewhere = httpx.MockTransport(lambda request: httpx.Response(404, json={"code": "not_found"}))
    known = httpx.MockTransport(identity)
    app.state.draft_clients = {
        "identity": DependencyClient("identity", "http://identity", transport=known),
        "directory": DependencyClient("directory", "http://directory", transport=elsewhere),
        "options": DependencyClient("options", "http://catalog", transport=httpx.ASGITransport(app=app)),
        "communications": DependencyClient("communications", "http://communications", transport=elsewhere),
    }
    app.state.l10_clients = {
        "identity": DependencyClient("identity", "http://identity", transport=known),
        "directory": DependencyClient("service-operations", "http://directory", transport=elsewhere),
        "communications": DependencyClient("communications", "http://communications", transport=elsewhere),
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://catalog")
    owner = await asyncpg.connect(database_access.owner_url)
    yield client, owner, accounts, demo_seed.customization_brand().id
    await client.aclose()
    for value in (*app.state.draft_clients.values(), *app.state.l10_clients.values()):
        await value.aclose()
    await pool.close()
    await owner.close()


@pytest.mark.asyncio
async def test_the_runs_own_buyer_gets_one_labelled_draft_on_the_saved_design_and_a_second_call_writes_nothing(world):
    client, owner, accounts, brand = world
    configuration = await save_design(owner, accounts["buyer"].id, brand)
    first = await client.post(path(RUN), headers={"Authorization": "Bearer buyer"})
    assert first.status_code == 200, first.text
    made = first.json()
    assert made["configuration_id"] == str(configuration) and made["path"] == "/custom-requests?draft=" + made["draft_id"]
    listed = await client.get("/v1/request-drafts", headers={"Authorization": "Bearer buyer"})
    assert [(item["watch_reference"], item["submitted_request_id"]) for item in listed.json()["items"]] == [(LABEL, None)]
    written = await counts(owner)
    again = await client.post(path(RUN), headers={"Authorization": "Bearer buyer"})
    assert again.status_code == 200 and again.json()["draft_id"] == made["draft_id"]
    assert await counts(owner) == written


@pytest.mark.asyncio
async def test_only_the_runs_own_buyer_may_ask(world):
    client, owner, accounts, brand = world
    await save_design(owner, accounts["rival"].id, brand)
    await save_design(owner, accounts["buyer"].id, brand)
    empty = await counts(owner)
    for who in ("Bearer rival", "Bearer other-run"):
        answer = await client.post(path(RUN), headers={"Authorization": who})
        assert answer.status_code == 403, answer.text
    assert (await client.post(path(RUN))).status_code == 401
    assert await counts(owner) == empty


@pytest.mark.asyncio
async def test_outside_the_demo_or_for_a_name_that_is_no_run_the_route_does_not_exist(world, monkeypatch):
    client, owner, accounts, brand = world
    await save_design(owner, accounts["buyer"].id, brand)
    empty = await counts(owner)
    assert (await client.post(path("demo"), headers={"Authorization": "Bearer buyer"})).status_code == 404
    monkeypatch.setenv("BT_ENVIRONMENT", "production")
    assert (await client.post(path(RUN), headers={"Authorization": "Bearer buyer"})).status_code == 404
    assert await counts(owner) == empty


@pytest.mark.asyncio
async def test_without_a_saved_design_it_says_try_later_and_writes_nothing(world):
    client, owner, accounts, brand = world
    empty = await counts(owner)
    answer = await client.post(path(RUN), headers={"Authorization": "Bearer buyer"})
    assert answer.status_code == 409, answer.text
    assert answer.json()["error"]["code"] == "try_later"
    assert await counts(owner) == empty
