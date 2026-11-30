"""The two sample business jobs of the demonstration, made on an isolated Orders database."""
from argparse import Namespace
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from service_app import demo_jobs

ROWS = ("l08_watches", "l08_orders", "l13_job_bindings", "l08_intake", "l13_payment_notices",
        "l13_payment_attempts", "l13_journal_groups", "l13_journal_entries", "l08_audit", "outbox")


async def counts(owner):
    return {table: await owner.fetchval(f"SELECT count(*) FROM {table}") for table in ROWS}


@pytest.mark.asyncio
async def test_demo_jobs_open_the_business_jobs_story_once(database_access, monkeypatch):
    settings = Settings(database_url=database_access.runtime_url, service_name="orders")
    app = create_app(settings)
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    account, business = uuid4(), str(demo_jobs.BUSINESS)
    staff = str(account)

    def identity(request):
        if request.url.path != "/internal/v1/principal":
            return httpx.Response(404)
        return httpx.Response(200, json={
            "actor": {"subject_id": staff, "session_id": "proof", "organization_id": business},
            "roles": ["dealer"], "permissions": [], "organizations": [business],
            "organization_grants": [{"organization_id": business, "roles": ["dealer"],
                                     "permissions": ["business.jobs.write", "business.records.read"]}],
        })

    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(identity))
        for name in ("identity", "catalog", "pricing", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")

    async def ask(path, **params):
        return await client.get(f"/v1/work-authority/jobs{path}", params={"organization_id": business, **params},
                                headers={"Authorization": "Bearer proof"})

    try:
        # Without a payment recovery operator nothing is made.
        monkeypatch.delenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", raising=False)
        before = await counts(owner)
        with pytest.raises(demo_jobs.Refused):
            await demo_jobs.run(pool, settings.modules_path, staff=account)
        # Outside the demonstration, or with no staff account chosen, the command stops before it connects.
        monkeypatch.delenv(demo_seed.SWITCH, raising=False)
        monkeypatch.setenv(demo_jobs.STAFF_SETTING, staff)
        assert await demo_jobs.main(Namespace(round=1)) == 2
        monkeypatch.setenv(demo_seed.SWITCH, demo_seed.SWITCH_VALUE)
        for unset in ("", "not-an-account"):
            monkeypatch.setenv(demo_jobs.STAFF_SETTING, unset)
            assert await demo_jobs.main(Namespace(round=1)) == 2
        assert await counts(owner) == before

        monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
        waiting = await demo_jobs.run(pool, settings.modules_path, staff=account)
        assert {job["state"] for job in waiting.values()} == {"awaiting_notification"}
        assert (await counts(owner))["l13_payment_attempts"] == before["l13_payment_attempts"]

        # What Orders records when Communications confirms the buyer's payment notice.
        await owner.execute(
            """UPDATE l08_orders SET state='awaiting_payment',notified_at=clock_timestamp(),
            deadline=clock_timestamp()+interval '48 hours',revision=revision+1
            WHERE organization_id=$1""", demo_jobs.BUSINESS)
        ready = await demo_jobs.run(pool, settings.modules_path, staff=account)
        assert ready["requested"]["state"] == "awaiting_payment"
        assert ready["in-progress"]["state"] == "paid_held"

        listed = await ask("")
        assert listed.status_code == 200, listed.text
        jobs = {job["id"]: job for job in listed.json()["items"]}
        requested, working = (jobs[ready[name]["order_id"]] for name in ("requested", "in-progress"))
        assert len(jobs) == 2
        assert (requested["order_kind"], requested["custody"], requested["payment_state"], requested["held"]) == (
            "customization_job", False, "pending", False)
        assert (working["order_kind"], working["custody"], working["payment_state"], working["held"]) == (
            "service_job", True, "paid_held", False)

        # The business can record progress on the received job, and the other one waits for the watch.
        authority = await ask("/" + working["id"], use="work", kind="progress")
        assert authority.status_code == 200, authority.text
        assert authority.json()["responsible_actor_id"] == staff
        assert authority.json()["payment_state"] == "paid_held"
        assert len(authority.json()["accepted_line_ids"]) == 1
        unreceived = await ask("/" + requested["id"])
        assert unreceived.status_code == 409 and unreceived.json()["error"]["code"] == "custody_not_current"
        assert await owner.fetchval("SELECT sum(amount_minor) FROM l13_journal_entries") == 0

        made = await counts(owner)
        assert await demo_jobs.run(pool, settings.modules_path, staff=account) == ready
        assert await counts(owner) == made

        # Another staff member never takes over a job that exists; a new round makes a fresh pair.
        with pytest.raises(demo_jobs.Refused):
            await demo_jobs.run(pool, settings.modules_path, staff=uuid4())
        assert await counts(owner) == made
        again = await demo_jobs.run(pool, settings.modules_path, staff=account, round_number=2)
        assert not {job["order_id"] for job in again.values()} & {job["order_id"] for job in ready.values()}
    finally:
        await client.aclose()
        for value in app.state.allocation_clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()


@pytest.mark.asyncio
async def test_demo_jobs_open_one_personal_order_at_the_made_up_brand(database_access, monkeypatch):
    settings = Settings(database_url=database_access.runtime_url, service_name="orders")
    app = create_app(settings)
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    account, brand = uuid4(), demo_seed.customization_brand().id
    staff, business = str(account), str(brand)

    def identity(request):
        if request.url.path != "/internal/v1/principal":
            return httpx.Response(404)
        return httpx.Response(200, json={
            "actor": {"subject_id": staff, "session_id": "proof", "organization_id": business},
            "roles": ["brand"], "permissions": [], "organizations": [business],
            "organization_grants": [{"organization_id": business, "roles": ["brand"],
                                     "permissions": ["business.jobs.write", "business.records.read"]}],
        })

    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(identity))
        for name in ("identity", "catalog", "pricing", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")

    async def ask(path, **params):
        return await client.get(f"/v1/work-authority/jobs{path}", params={"organization_id": business, **params},
                                headers={"Authorization": "Bearer proof"})

    async def make():
        return await demo_jobs.run(pool, settings.modules_path, staff=account, jobs=demo_jobs.BRAND_JOBS)

    try:
        monkeypatch.setenv(demo_seed.SWITCH, demo_seed.SWITCH_VALUE)
        monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
        assert (await make())["personal"]["state"] == "awaiting_notification"
        await owner.execute(
            """UPDATE l08_orders SET state='awaiting_payment',notified_at=clock_timestamp(),
            deadline=clock_timestamp()+interval '48 hours',revision=revision+1
            WHERE organization_id=$1""", brand)
        ready = await make()
        assert list(ready) == ["personal"] and ready["personal"]["state"] == "paid_held"

        listed = await ask("")
        assert listed.status_code == 200, listed.text
        job, = listed.json()["items"]
        assert job["id"] == ready["personal"]["order_id"]
        assert (job["order_kind"], job["custody"], job["payment_state"], job["held"]) == (
            "customization_job", True, "paid_held", False)
        authority = await ask("/" + job["id"], use="work", kind="progress")
        assert authority.status_code == 200, authority.text
        assert authority.json()["responsible_actor_id"] == staff
        assert await owner.fetchval("SELECT seller_type FROM l13_order_quotes") == "brand"
        assert await owner.fetchval("SELECT buyer_id FROM l08_orders") == demo_seed.account("demo", "buyer").id

        made = await counts(owner)
        assert await make() == ready
        assert await counts(owner) == made
    finally:
        await client.aclose()
        for value in app.state.allocation_clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()
