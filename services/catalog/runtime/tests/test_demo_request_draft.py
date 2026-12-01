"""Before each Lab walk the demonstration's buyer has exactly one fresh unsent draft for step 27, however often the
setup runs, and the drafts earlier walks left behind are retired, never removed.

Lab walk 046 found four drafts on Karim's custom requests page: one already sent by an earlier walk, one bound to
an older saved design whose revision had moved on, and two untried, all labelled alike.
"""

import importlib
import json
from argparse import Namespace
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import asyncpg
import httpx
import pytest

from bt_bulkheads import DependencyClient
from bt_contracts.catalog.request_drafts import DraftInput
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

LABEL = "Sample watch for the Lab walk"
BASE, CALIBER = "Sample Cedar-39 base", "Sample automatic caliber"
LEFTOVER = "Sample Casio F-91W (demo purchase)"
TABLES = ("l08_request_drafts", "l08_retired_drafts", "l08_draft_audit", "catalog_customization_requests")


def definition(component):
    return {"component": component, "label": {"en": "Sample " + component, "ar": "عينة"}, "base_models": [BASE],
            "calibers": [CALIBER], "available": True, "details": {}}


def content(**values):
    return DraftInput(kind="customization", watch_context="owned_watch", watch_reference=LEFTOVER,
                      **values).model_dump(mode="json")


async def counts(owner):
    return {table: await owner.fetchval(f"SELECT count(*) FROM {table}") for table in TABLES}


async def design(owner, buyer, brand, options, revision, updated_at):
    """A saved design as the Personalize page leaves it: the buyer's choices at the demo brand."""
    configuration = uuid4()
    await owner.execute(
        "INSERT INTO l10_configurations(id,owner_id,brand_id,base_model,caliber,revision,updated_at)"
        " VALUES($1,$2,$3,$4,$5,$6,$7)", configuration, buyer, brand, BASE, CALIBER, revision, updated_at)
    for kind, (option, component) in options.items():
        await owner.execute(
            "INSERT INTO l10_selections(configuration_id,kind,component,brand_id,option_id,option_revision)"
            " VALUES($1,$2,$3,$4,$5,1)", configuration, kind, component, brand, option)
    return configuration


async def draft(owner, buyer, value, updated_at):
    draft_id = uuid4()
    await owner.execute(
        "INSERT INTO l08_request_drafts(id,owner_id,content,updated_at) VALUES($1,$2,$3::jsonb,$4)",
        draft_id, buyer, json.dumps(value), updated_at)
    return draft_id


async def send(owner, buyer, brand, draft_id):
    """What the send step leaves on a draft: a submitted request that points at it for good."""
    request_id = uuid4()
    await owner.execute("INSERT INTO catalog_customization_requests(id,draft_id,buyer_id,brand_id) VALUES($1,$2,$3,$4)",
                        request_id, draft_id, buyer, brand)
    await owner.execute("UPDATE l08_request_drafts SET submitted_request_id=$2 WHERE id=$1", draft_id, request_id)


@pytest.mark.asyncio
async def test_karim_has_exactly_one_fresh_unsent_draft_and_a_second_run_changes_nothing(database_access, monkeypatch):
    karim, rival = demo_seed.account("demo", "buyer"), demo_seed.account("demo", "rival")
    assert karim.display_name == "Karim Nassar"
    brand = demo_seed.customization_brand().id
    buyer = {"Authorization": "Bearer karim"}

    def identity(request):
        if request.headers.get("Authorization") != buyer["Authorization"]:
            return httpx.Response(401)
        return httpx.Response(200, json={
            "actor": {"subject_id": str(karim.id), "session_id": "proof", "organization_id": None},
            "roles": ["buyer"], "permissions": [], "organizations": [], "organization_grants": [],
        })

    app = create_app(Settings(database_url=database_access.runtime_url, service_name="catalog"))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    elsewhere = httpx.MockTransport(lambda request: httpx.Response(404, json={"code": "not_found"}))
    known = httpx.MockTransport(identity)
    # The draft pages read the saved design back from Catalog itself, as they do on the site.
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
    now = datetime.now(timezone.utc)

    async def listed():
        answer = await client.get("/v1/request-drafts", headers=buyer)
        assert answer.status_code == 200, answer.text
        return answer.json()

    async def readiness(draft_id):
        answer = await client.get(f"/v1/request-drafts/{draft_id}/readiness", headers=buyer)
        assert answer.status_code == 200, answer.text
        return answer.json()["configuration"]

    try:
        color, dial = uuid4(), uuid4()
        for kind, option, component in (("color", color, "case"), ("dial", dial, "dial")):
            await owner.execute(
                "INSERT INTO l10_options(brand_id,kind,option_id,revision,definition,created_by)"
                " VALUES($1,$2,$3,1,$4::jsonb,$5)", brand, kind, option, json.dumps(definition(component)), uuid4())
        # An older design, saved again since one walk bound a draft to it, and the newest design.
        older = await design(owner, karim.id, brand, {"color": (color, "case")}, 2, now - timedelta(hours=3))
        current = await design(owner, karim.id, brand, {"color": (color, "case"), "dial": (dial, "dial")}, 1,
                               now - timedelta(hours=1))
        # What earlier walks left: a sent draft, one bound to the older design's first revision, two untried.
        sent = await draft(owner, karim.id, content(configuration_id=str(older), configuration_revision=1),
                           now - timedelta(hours=5))
        await send(owner, karim.id, brand, sent)
        stale = await draft(owner, karim.id, content(configuration_id=str(older), configuration_revision=1),
                            now - timedelta(hours=4))
        untried = [await draft(owner, karim.id, content(), now - timedelta(minutes=minutes)) for minutes in (30, 20)]
        someone_else = await draft(owner, rival.id, content(), now - timedelta(minutes=10))

        # Today: four drafts labelled alike, and the one bound to the older design cannot be reviewed.
        before = await listed()
        assert before["total"] == 4
        assert {item["watch_reference"] for item in before["items"]} == {LEFTOVER}
        assert (await readiness(stale)) == {"status": "unavailable", "code": "stale_configuration"}

        # The setup belongs to the demonstration only; otherwise nothing is written.
        demo_request_draft = importlib.import_module("service_app.demo_request_draft")
        empty = await counts(owner)
        monkeypatch.delenv(demo_seed.SWITCH, raising=False)
        assert await demo_request_draft.main(Namespace()) == 2
        assert await counts(owner) == empty
        monkeypatch.setenv(demo_seed.SWITCH, demo_seed.SWITCH_VALUE)

        made = await demo_request_draft.run(pool)
        assert made["created"] is True
        assert made["configuration_id"] == str(current) and made["configuration_revision"] == 1
        assert sorted(made["retired"]) == sorted(str(item) for item in (stale, *untried))
        assert made["path"] == "/custom-requests?draft=" + made["draft_id"]

        # Karim's Resume draft list now holds exactly one unsent draft, his fresh one, and the sent one he made.
        after = await listed()
        assert after["total"] == 2
        unsent = [item for item in after["items"] if item["submitted_request_id"] is None]
        assert [item["id"] for item in unsent] == [made["draft_id"]]
        fresh = unsent[0]
        assert (fresh["watch_reference"], fresh["kind"], fresh["watch_context"], fresh["revision"]) == (
            LABEL, "customization", "owned_watch", 1)
        assert (fresh["configuration_id"], fresh["configuration_revision"], fresh["brand_id"]) == (
            str(current), 1, str(brand))
        assert fresh["options"] == {"color": str(color), "dial": str(dial)}
        assert [item["id"] for item in after["items"] if item["submitted_request_id"]] == [str(sent)]

        # It is bound to the current revision of his current design, so the review step reads it.
        bound = await readiness(made["draft_id"])
        assert bound["status"] == "available"
        assert (bound["data"]["configuration_id"], bound["data"]["configuration_revision"]) == (str(current), 1)

        # Nothing was removed or changed: the retired drafts are still there and still open by their own link,
        # and another buyer's draft is not touched.
        seeded = await counts(owner)
        assert {table: seeded[table] - empty[table] for table in TABLES} == {
            "l08_request_drafts": 1, "l08_retired_drafts": 3, "l08_draft_audit": 4,
            "catalog_customization_requests": 0}
        for retired in (stale, *untried):
            opened = await client.get(f"/v1/request-drafts/{retired}", headers=buyer)
            assert opened.status_code == 200, opened.text
            assert opened.json()["revision"] == 1
        assert await owner.fetchval("SELECT count(*) FROM l08_retired_drafts WHERE draft_id=$1", someone_else) == 0

        # A second run changes nothing and answers the same draft.
        again = await demo_request_draft.run(pool)
        assert again == {**made, "created": False, "retired": []}
        assert await counts(owner) == seeded
        assert await listed() == after

        # The next walk sends it, after saving a design of its own; the setup before the following walk makes one
        # new fresh draft on that newest design, keeps the sent one listed, and a rerun again writes nothing.
        await send(owner, karim.id, brand, made["draft_id"])
        newest = await design(owner, karim.id, brand, {"color": (color, "case"), "dial": (dial, "dial")}, 1, now)
        following = await demo_request_draft.run(pool)
        assert following["created"] is True and following["retired"] == []
        assert following["draft_id"] not in (made["draft_id"], str(sent))
        assert following["configuration_id"] == str(newest)
        assert await demo_request_draft.run(pool) == {**following, "created": False}
        listed_now = await listed()
        assert [item["id"] for item in listed_now["items"] if item["submitted_request_id"] is None] == [
            following["draft_id"]]
        assert {item["id"] for item in listed_now["items"] if item["submitted_request_id"]} == {
            str(sent), made["draft_id"]}
    finally:
        await client.aclose()
        for value in (*app.state.draft_clients.values(), *app.state.l10_clients.values()):
            await value.aclose()
        await pool.close()
        await owner.close()


@pytest.mark.asyncio
async def test_without_a_saved_design_the_setup_stops_and_writes_nothing(database_access, monkeypatch):
    karim = demo_seed.account("demo", "buyer")
    owner = await asyncpg.connect(database_access.owner_url)
    pool = await db.create_pool(database_access.runtime_url)
    try:
        leftover = await draft(owner, karim.id, content(), datetime.now(timezone.utc))
        demo_request_draft = importlib.import_module("service_app.demo_request_draft")
        empty = await counts(owner)
        monkeypatch.setenv(demo_seed.SWITCH, demo_seed.SWITCH_VALUE)
        with pytest.raises(demo_request_draft.Refused, match="Save a design as Karim"):
            await demo_request_draft.run(pool)
        assert await counts(owner) == empty
        assert await owner.fetchval("SELECT submitted_request_id FROM l08_request_drafts WHERE id=$1", leftover) is None
    finally:
        await pool.close()
        await owner.close()
