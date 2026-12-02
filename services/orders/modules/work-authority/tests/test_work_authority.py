"""Orders work authority and incident holds on accepted business jobs, on an isolated database."""
import asyncio
import json
import sys
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import asyncpg
import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

WRITE, RECORDS = "business.jobs.write", "business.records.read"
MONEY = ("l13_payment_attempts", "l13_journal_groups", "l13_journal_entries", "l13_money_operations")


@pytest_asyncio.fixture
async def orders(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name="orders"))
    app.state.pool = await db.create_pool(database_access.runtime_url)
    users, calls, delays = {}, [], {}

    async def upstream(request):
        calls.append((request.url.host, request.url.path))
        if request.url.host != "identity" or request.url.path != "/internal/v1/principal":
            return httpx.Response(404)
        await asyncio.sleep(delays.get("identity", 0))
        token = request.headers.get("Authorization", "").removeprefix("Bearer ")
        if token not in users:
            return httpx.Response(401)
        named = request.url.params.get("organization_id")
        if named is None:
            return httpx.Response(200, json={**users[token], "actor": {**users[token]["actor"], "organization_id": None}})
        if named not in users[token]["organizations"]:
            return httpx.Response(403)
        return httpx.Response(200, json=users[token])

    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(upstream))
        for name in ("identity", "catalog", "pricing", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")
    owner = await asyncpg.connect(database_access.owner_url)

    def member(org, permissions=(WRITE,)):
        subject = uuid4()
        users[str(subject)] = {
            "actor": {"subject_id": str(subject), "session_id": "proof", "organization_id": str(org)},
            "roles": ["brand"],
            "permissions": [],
            "organizations": [str(org)],
            "organization_grants": [
                {"organization_id": str(org), "permissions": list(permissions), "roles": ["brand"]}
            ],
        }
        return subject, {"Authorization": "Bearer " + str(subject)}

    async def job(org, *, state="awaiting_payment", custody=True, total=420000):
        order, watch, quote, seller, buyer = [uuid4() for _ in range(5)]
        lines = [str(uuid4()), str(uuid4())]
        async with owner.transaction():
            await owner.execute(
                """INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode,
                status,source_id,source_kind,revision) VALUES($1,$2,$3,$4,1,'fixed','reserved',$5,'service_job',2)""",
                watch, uuid4(), seller, org, order,
            )
            await owner.execute(
                """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,organization_id,quote_id,state,
                currency,total_minor,order_kind) VALUES($1,$2,$3,$4,$5,$6,$7,'awaiting_payment','USD',$8,'service_job')""",
                order, watch, uuid4(), buyer, seller, org, quote, total,
            )
            binding = {
                "operation_key": "job:" + str(order), "actor_id": str(buyer), "organization_id": str(org),
                "order_id": str(order), "watch_id": str(watch), "expected_revision": 1,
                "source_id": str(uuid4()), "source_revision": 3, "quote_id": str(quote), "quote_revision": 2,
                "policy_revision": 4, "order_kind": "service_job", "accepted_line_ids": lines,
            }
            await owner.execute(
                "INSERT INTO l13_job_bindings(order_id,binding) VALUES($1,$2::jsonb)", order, json.dumps(binding)
            )
            if state == "paid_held":
                # A real held payment: a confirmed attempt and its exactly balanced journal group.
                attempt, group = uuid4(), uuid4()
                await owner.execute(
                    "INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)", order, uuid4()
                )
                await owner.execute(
                    """INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,
                    total_minor,route,reference,state) VALUES($1,$2,$3,$4,2,'USD',$5,'card',$6,'confirmed')""",
                    attempt, order, buyer, quote, total, "proof-" + str(attempt),
                )
                await owner.execute(
                    "INSERT INTO l13_journal_groups(id,order_id,attempt_id,currency,total_minor) VALUES($1,$2,$3,'USD',$4)",
                    group, order, attempt, total,
                )
                await owner.execute(
                    """INSERT INTO l13_journal_entries(group_id,account,amount_minor)
                    VALUES($1,'simulated_clearing',$2),($1,'buyer_held',$3)""",
                    group, total, -total,
                )
                await owner.execute("UPDATE l08_orders SET state='paid_held' WHERE id=$1", order)
            elif state != "awaiting_payment":
                await owner.execute("UPDATE l08_orders SET state=$2 WHERE id=$1", order, state)
        custodian = uuid4()
        if custody:
            await owner.execute(
                """INSERT INTO l08_intake(id,order_id,actor_id,actual_watch,accessories,location,condition,occurred_at,
                revision) VALUES($1,$2,$3,'Steel watch','[]'::jsonb,'Front desk','Light wear',clock_timestamp(),2)""",
                uuid4(), order, custodian,
            )
        return {"order": order, "watch": watch, "quote": quote, "lines": lines, "custodian": custodian}

    def command(org, actor, item, kind="loss", operation=None, **changes):
        now = datetime.now(timezone.utc)
        value = {
            "schema_version": "authorized-work.v1", "operation_id": str(operation or uuid4()),
            "subject_id": str(item["order"]), "watch_id": str(item["watch"]), "actor_id": str(actor),
            "organization_id": str(org), "expected_revision": 0, "source_revision": 3,
            "quote_id": str(item["quote"]), "quote_revision": 2, "policy_revision": 4, "kind": kind,
            "line_ids": [], "parts": [], "readings": [], "note": "The crown was found loose on arrival.",
            "observed_at": now.isoformat(), "next_actor": str(item["custodian"]),
            "next_action": "Call the customer about the crown.", "next_review_at": (now + timedelta(hours=2)).isoformat(),
        }
        return value | changes

    def routes_globals():
        return next(
            vars(module) for name, module in list(sys.modules.items()) if name.endswith("L19_work_authority.routes")
        )

    yield type("Orders", (), dict(
        app=app, client=client, owner=owner, member=member, job=job, command=command, calls=calls,
        delays=delays, routes_globals=staticmethod(routes_globals),
    ))
    await client.aclose()
    for value in app.state.allocation_clients.values():
        await value.aclose()
    await app.state.pool.close()
    await owner.close()


def code(response):
    return response.json()["error"]["code"]


async def read(o, org, headers, item, **params):
    return await o.client.get(
        f"/v1/work-authority/jobs/{item['order']}", params={"organization_id": str(org), **params}, headers=headers
    )


async def hold(o, org, headers, item, body):
    return await o.client.post(
        f"/v1/work-authority/jobs/{item['order']}/holds", params={"organization_id": str(org)}, json=body,
        headers=headers,
    )


async def counts(o):
    return {table: await o.owner.fetchval(f"SELECT count(*) FROM {table}") for table in MONEY}


@pytest.mark.asyncio
async def test_authority_answers_every_current_fact(orders):
    org = uuid4()
    actor, headers = orders.member(org, (RECORDS,))
    item = await orders.job(org, state="paid_held")
    response = await read(orders, org, headers, item)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["actor_id"] == str(actor) and body["organization_id"] == str(org)
    assert body["subject_id"] == str(item["order"]) and body["watch_id"] == str(item["watch"])
    assert (body["source_revision"], body["quote_id"], body["quote_revision"], body["policy_revision"]) == (
        3, str(item["quote"]), 2, 4
    )
    assert body["accepted_line_ids"] == body["required_line_ids"] == item["lines"]
    assert body["responsible_actor_id"] == str(item["custodian"])
    assert body["state"] == "authorized" and body["payment_state"] == "paid_held"
    assert body["custody_current"] is True and body["commitment_current"] is True
    remaining = datetime.fromisoformat(body["valid_until"]) - datetime.now(timezone.utc)
    assert timedelta(seconds=0) < remaining <= timedelta(seconds=60)


@pytest.mark.asyncio
@pytest.mark.parametrize("state,expected", [
    ("awaiting_notification", "pending"), ("awaiting_payment", "pending"), ("payment_unknown", "pending"),
])
async def test_authority_reports_payment_not_yet_held(orders, state, expected):
    org = uuid4()
    _, headers = orders.member(org)
    item = await orders.job(org, state=state)
    response = await read(orders, org, headers, item, use="work", kind="progress")
    assert response.status_code == 200 and response.json()["payment_state"] == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["awaiting_payment", "payment_unknown"])
async def test_the_job_list_reads_an_overdue_unpaid_job_as_under_review(orders, state):
    org = uuid4()
    _, headers = orders.member(org)
    item = await orders.job(org, state=state)

    async def listed():
        response = await orders.client.get("/v1/work-authority/jobs", params={"organization_id": str(org)},
                                           headers=headers)
        assert response.status_code == 200, response.text
        return response.json()["items"][0]["payment_state"]

    await orders.owner.execute("UPDATE l08_orders SET deadline=clock_timestamp()+interval '1 hour' WHERE id=$1",
                               item["order"])
    assert await listed() == "pending"
    await orders.owner.execute("UPDATE l08_orders SET deadline=clock_timestamp()-interval '1 second' WHERE id=$1",
                               item["order"])
    assert await listed() == "expired_review"


async def returning(o, item, trouble):
    """Money leaving a held payment, or a movement left to reconcile, while the order row still says held."""
    movement = uuid4()
    kind = "release" if trouble == "release" else "refund"
    # A late answer to a declined movement still leaves it to reconcile.
    state = "declined" if trouble in ("declined_refund", "reconciliation") else "pending"
    await o.owner.execute(
        """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,state,next_actor)
        VALUES($1,$2,$3,'{}'::jsonb,'{}'::jsonb,1000,0,$4,$5)""",
        movement, item["order"], kind, state, uuid4(),
    )
    if trouble == "reconciliation":
        await o.owner.execute(
            "INSERT INTO l13_money_reconciliations(event_id,operation_id,order_id,next_actor) VALUES($1,$2,$3,$4)",
            uuid4(), movement, item["order"], uuid4(),
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("trouble", ["refund", "release", "reconciliation"])
async def test_held_payment_stops_counting_once_money_is_returning_or_unreconciled(orders, trouble):
    # Regression: the stored order state alone reported a disputed or returning payment as still held.
    org = uuid4()
    actor, headers = orders.member(org)
    item = await orders.job(org, state="paid_held")
    await returning(orders, item, trouble)
    assert await orders.owner.fetchval("SELECT state FROM l08_orders WHERE id=$1", item["order"]) == "paid_held"
    answer = await read(orders, org, headers, item, use="work", kind="progress")
    assert answer.status_code == 200 and answer.json()["payment_state"] == "pending", answer.text
    listed = await orders.client.get(
        "/v1/work-authority/jobs", params={"organization_id": str(org)}, headers=headers
    )
    assert [row["payment_state"] for row in listed.json()["items"]] == ["pending"], listed.text
    changed = await hold(orders, org, headers, item, orders.command(org, actor, item, kind="material_change"))
    assert changed.status_code == 409 and code(changed) == "unpaid"
    # An incident is still recorded, so a loss or damage never waits on the money.
    damaged = await hold(orders, org, headers, item, orders.command(org, actor, item, kind="damage"))
    assert damaged.status_code == 200 and damaged.json()["hold_revision"] == 1


@pytest.mark.asyncio
async def test_a_declined_refund_leaves_the_payment_held(orders):
    org = uuid4()
    actor, headers = orders.member(org)
    item = await orders.job(org, state="paid_held")
    await returning(orders, item, "declined_refund")
    assert (await read(orders, org, headers, item)).json()["payment_state"] == "paid_held"
    changed = await hold(orders, org, headers, item, orders.command(org, actor, item, kind="material_change"))
    assert changed.status_code == 200, changed.text


@pytest.mark.asyncio
async def test_authority_refuses_a_member_without_the_capability(orders):
    org = uuid4()
    _, records_only = orders.member(org, (RECORDS,))
    _, nothing = orders.member(org, ())
    item = await orders.job(org)
    assert (await read(orders, org, nothing, item)).status_code == 403
    # Reading is allowed with the records permission; working needs the jobs permission.
    assert (await read(orders, org, records_only, item)).status_code == 200
    assert (await read(orders, org, records_only, item, use="work", kind="progress")).status_code == 403


@pytest.mark.asyncio
async def test_a_member_who_works_jobs_reads_a_care_arrival_receipt_and_never_a_sales(orders):
    org = uuid4()
    _, jobs_only = orders.member(org, (WRITE,))
    _, nothing = orders.member(org, ())
    item = await orders.job(org)
    receipt = await orders.owner.fetchval("SELECT id FROM l08_intake WHERE order_id=$1", item["order"])
    url = f"/v1/custody/receipts/{receipt}"
    proof = await orders.client.get(url, headers=jobs_only)
    assert proof.status_code == 200 and proof.json()["valid"] is True
    assert (await orders.client.get(url, headers=nothing)).status_code == 403
    await orders.owner.execute("UPDATE l08_orders SET order_kind='sale' WHERE id=$1", item["order"])
    assert (await orders.client.get(url, headers=jobs_only)).status_code == 403


@pytest.mark.asyncio
async def test_authority_never_answers_for_another_business(orders):
    org, other = uuid4(), uuid4()
    _, headers = orders.member(other)
    item = await orders.job(org)
    response = await read(orders, other, headers, item)
    assert response.status_code == 404 and code(response) == "job_unknown"
    # Naming the job's business without belonging to it is refused by the current identity.
    assert (await read(orders, org, headers, item)).status_code == 403
    unknown = {**item, "order": uuid4()}
    assert code(await read(orders, other, headers, unknown)) == "job_unknown"


@pytest.mark.asyncio
async def test_authority_refuses_when_custody_is_not_current(orders):
    org = uuid4()
    actor, headers = orders.member(org)
    item = await orders.job(org, custody=False)
    response = await read(orders, org, headers, item)
    assert response.status_code == 409 and code(response) == "custody_not_current"
    refused = await hold(orders, org, headers, item, orders.command(org, actor, item))
    assert refused.status_code == 409 and code(refused) == "custody_not_current"


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["released", "expired", "other_source"])
async def test_authority_refuses_when_the_commitment_is_not_current(orders, change):
    org = uuid4()
    actor, headers = orders.member(org)
    item = await orders.job(org)
    if change == "released":
        await orders.owner.execute("UPDATE l08_watches SET status='available',source_id=NULL WHERE id=$1", item["watch"])
    elif change == "expired":
        await orders.owner.execute("UPDATE l08_orders SET state='expired_fenced' WHERE id=$1", item["order"])
    else:
        await orders.owner.execute("UPDATE l08_watches SET source_id=$2 WHERE id=$1", item["watch"], uuid4())
    response = await read(orders, org, headers, item)
    assert response.status_code == 409 and code(response) == "commitment_not_current"
    refused = await hold(orders, org, headers, item, orders.command(org, actor, item))
    assert refused.status_code == 409 and code(refused) == "commitment_not_current"


@pytest.mark.asyncio
async def test_hold_receipt_holds_work_handover_and_payout_without_moving_money(orders):
    org = uuid4()
    actor, headers = orders.member(org)
    item = await orders.job(org, state="paid_held")
    before = await counts(orders)
    orders.calls.clear()
    body = orders.command(org, actor, item, kind="damage")
    response = await hold(orders, org, headers, item, body)
    assert response.status_code == 200, response.text
    receipt = response.json()
    assert receipt == {
        "actor_id": str(actor), "organization_id": str(org), "quote_id": str(item["quote"]), "quote_revision": 2,
        "policy_revision": 4, "operation_id": body["operation_id"], "subject_id": str(item["order"]),
        "watch_id": str(item["watch"]), "source_revision": 3, "state": "held", "work_held": True,
        "handover_held": True, "payout_held": True, "invalidates_quality": True, "hold_revision": 1,
    }
    assert await counts(orders) == before
    assert await orders.owner.fetchval("SELECT state FROM l08_orders WHERE id=$1", item["order"]) == "paid_held"
    assert {host for host, _ in orders.calls} == {"identity"}
    stored = await orders.owner.fetchrow("SELECT * FROM l19_order_work_holds WHERE operation_id=$1", body["operation_id"])
    assert stored["kind"] == "damage" and stored["hold_revision"] == 1
    assert "crown" not in json.dumps(json.loads(stored["receipt"]))
    audit = await orders.owner.fetchrow(
        "SELECT * FROM l08_audit WHERE resource_id=$1 AND action='work-hold'", item["order"]
    )
    assert audit["actor_key"] == "user:" + str(actor) and audit["revision"] == 1
    # Work on a held job is refused until Orders resolves the incident; another incident may still be held.
    held = await read(orders, org, headers, item, use="work", kind="progress")
    assert held.status_code == 409 and code(held) == "work_held"
    assert (await read(orders, org, headers, item)).status_code == 200
    second = await hold(orders, org, headers, item, orders.command(org, actor, item, kind="loss"))
    assert second.status_code == 200 and second.json()["hold_revision"] == 2


@pytest.mark.asyncio
async def test_hold_replay_returns_the_same_receipt_and_conflicts_on_changed_bytes(orders):
    org = uuid4()
    actor, headers = orders.member(org)
    item = await orders.job(org)
    body = orders.command(org, actor, item)
    first = await hold(orders, org, headers, item, body)
    again = await hold(orders, org, headers, item, body)
    assert first.status_code == again.status_code == 200 and first.json() == again.json()
    changed = await hold(orders, org, headers, item, {**body, "note": "A different incident."})
    assert changed.status_code == 409 and code(changed) == "hold_conflict"
    other = await orders.job(org)
    reused = await hold(orders, org, headers, other, orders.command(org, actor, other, operation=body["operation_id"]))
    assert reused.status_code == 409 and code(reused) == "hold_conflict"
    assert await orders.owner.fetchval("SELECT count(*) FROM l19_order_work_holds") == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("field,value", [
    # Fixed references: a test name that changes between collection and run never counts as run.
    ("source_revision", 2), ("quote_revision", 1), ("policy_revision", 5), ("quote_id", str(UUID(int=1))),
    ("watch_id", str(UUID(int=2))),
])
async def test_hold_refuses_stale_bindings(orders, field, value):
    org = uuid4()
    actor, headers = orders.member(org)
    item = await orders.job(org)
    response = await hold(orders, org, headers, item, orders.command(org, actor, item, **{field: value}))
    assert response.status_code == 409 and code(response) == "stale"
    assert await orders.owner.fetchval("SELECT count(*) FROM l19_order_work_holds") == 0


@pytest.mark.asyncio
async def test_hold_scope_and_kind_follow_the_caller(orders):
    org = uuid4()
    actor, headers = orders.member(org)
    _, records_only = orders.member(org, (RECORDS,))
    item = await orders.job(org)
    assert (await hold(orders, org, headers, item, orders.command(org, uuid4(), item))).status_code == 403
    assert (await hold(orders, org, records_only, item, orders.command(org, actor, item))).status_code == 403
    progress = await hold(orders, org, headers, item, orders.command(org, actor, item, kind="progress"))
    assert progress.status_code == 422 and code(progress) == "hold_kind"
    unpaid = await hold(orders, org, headers, item, orders.command(org, actor, item, kind="material_change"))
    assert unpaid.status_code == 409 and code(unpaid) == "unpaid"
    paid = await orders.job(org, state="paid_held")
    changed = await hold(orders, org, headers, paid, orders.command(org, actor, paid, kind="material_change"))
    assert changed.status_code == 200 and changed.json()["hold_revision"] == 1


@pytest.mark.asyncio
async def test_every_answer_is_bounded_by_the_deadline(orders, monkeypatch):
    org = uuid4()
    actor, headers = orders.member(org)
    item = await orders.job(org)
    monkeypatch.setitem(orders.routes_globals(), "DEADLINE_SECONDS", 0.2)
    orders.delays["identity"] = 0.6
    started = asyncio.get_running_loop().time()
    response = await read(orders, org, headers, item)
    assert response.status_code == 503 and code(response) == "orders_unavailable"
    assert asyncio.get_running_loop().time() - started < 0.5
    held = await hold(orders, org, headers, item, orders.command(org, actor, item))
    assert held.status_code == 503 and code(held) == "orders_unavailable"
    assert await orders.owner.fetchval("SELECT count(*) FROM l19_order_work_holds") == 0


@pytest.mark.asyncio
async def test_each_listed_job_carries_the_position_that_resumes_after_it(orders):
    # Regression: a caller that showed only part of a page could repeat a job once a newer one arrived.
    org = uuid4()
    _, headers = orders.member(org, (RECORDS,))
    items = [await orders.job(org) for _ in range(3)]

    async def listed(**params):
        response = await orders.client.get(
            "/v1/work-authority/jobs", params={"organization_id": str(org), **params}, headers=headers
        )
        assert response.status_code == 200, response.text
        return response.json()

    first = await listed()
    await orders.job(org)
    rest = await listed(cursor=first["items"][0]["cursor"])
    assert [row["id"] for row in rest["items"]] == [str(items[1]["order"]), str(items[0]["order"])]
    assert rest["next_cursor"] is None


@pytest.mark.asyncio
async def test_jobs_page_lists_this_business_newest_first(orders):
    org, other = uuid4(), uuid4()
    _, headers = orders.member(org, (RECORDS,))
    items = [await orders.job(org, custody=held) for held in (False, True, True)]
    await orders.job(other)
    await orders.owner.execute("UPDATE l08_orders SET state='expired_released' WHERE id=$1", items[0]["order"])
    actor, writer = orders.member(org)
    await hold(orders, org, writer, items[1], orders.command(org, actor, items[1]))
    first = await orders.client.get(
        "/v1/work-authority/jobs", params={"organization_id": str(org), "limit": 1}, headers=headers
    )
    assert first.status_code == 200, first.text
    page = first.json()
    assert [row["id"] for row in page["items"]] == [str(items[2]["order"])] and page["next_cursor"]
    second = await orders.client.get(
        "/v1/work-authority/jobs", params={"organization_id": str(org), "limit": 1, "cursor": page["next_cursor"]},
        headers=headers,
    )
    rows = second.json()["items"]
    assert [row["id"] for row in rows] == [str(items[1]["order"])] and second.json()["next_cursor"] is None
    assert rows[0]["hold_kind"] == "loss" and rows[0]["held_since"]
    assert rows[0] | {"created_at": None, "cursor": None, "held_since": None} == {
        "id": str(items[1]["order"]), "watch_id": str(items[1]["watch"]), "order_kind": "service_job",
        "payment_state": "pending", "custody": True, "held": True, "created_at": None, "cursor": None,
        "hold_kind": "loss", "held_since": None, "request_id": rows[0]["request_id"], "custody_receipt_id": rows[0]["custody_receipt_id"],
    }
    assert rows[0]["custody_receipt_id"] == str(await orders.owner.fetchval(
        "SELECT id FROM l08_intake WHERE order_id=$1 ORDER BY revision DESC LIMIT 1", items[1]["order"]))
    # A lapsed job stays listed while the shop has the watch.
    await orders.owner.execute("UPDATE l08_orders SET state='expired_fenced' WHERE id=$1", items[2]["order"])
    lapsed = await orders.client.get(
        "/v1/work-authority/jobs", params={"organization_id": str(org)}, headers=headers
    )
    assert [(row["id"], row["payment_state"]) for row in lapsed.json()["items"]] == [
        (str(items[2]["order"]), "expired_review"), (str(items[1]["order"]), "pending")]
    await orders.owner.execute("UPDATE l08_orders SET state='expired_released' WHERE id=$1", items[2]["order"])
    released = await orders.client.get(
        "/v1/work-authority/jobs", params={"organization_id": str(org)}, headers=headers
    )
    assert [row["payment_state"] for row in released.json()["items"]][0] == "expired"
    forged = await orders.client.get(
        "/v1/work-authority/jobs", params={"organization_id": str(org), "cursor": "not-a-page"}, headers=headers
    )
    assert forged.status_code == 422 and code(forged) == "invalid_cursor"
    _, nothing = orders.member(org, ())
    assert (await orders.client.get(
        "/v1/work-authority/jobs", params={"organization_id": str(org)}, headers=nothing
    )).status_code == 403


ARRIVAL = {"actual_watch": "Steel dress watch", "location": "Service counter", "condition": "Light wear on the case"}


async def receive(o, org, headers, item, **changes):
    return await o.client.post(
        f"/v1/work-authority/jobs/{item['order']}/received", params={"organization_id": str(org)},
        json=ARRIVAL | changes, headers=headers,
    )


@pytest.mark.asyncio
async def test_the_business_records_the_watch_arrival_once(orders):
    org = uuid4()
    actor, headers = orders.member(org)
    item = await orders.job(org, custody=False)
    before = await counts(orders)
    first = await receive(orders, org, headers, item, accessories=["Original box"])
    assert first.status_code == 200, first.text
    assert first.json() == {"subject_id": str(item["order"]), "custody_current": True, "recorded": True}
    again = await receive(orders, org, headers, item, condition="A second report")
    assert again.status_code == 200 and again.json()["recorded"] is False
    rows = await orders.owner.fetch("SELECT * FROM l08_intake WHERE order_id=$1", item["order"])
    assert len(rows) == 1 and rows[0]["actor_id"] == actor and rows[0]["condition"] == ARRIVAL["condition"]
    assert json.loads(rows[0]["accessories"]) == ["Original box"]
    order = await orders.owner.fetchrow("SELECT state,revision FROM l08_orders WHERE id=$1", item["order"])
    assert order["state"] == "awaiting_payment" and order["revision"] == rows[0]["revision"]
    history = await orders.owner.fetch(
        "SELECT actor_key,revision FROM l08_audit WHERE resource_id=$1 AND action='pre-release-intake'", item["order"]
    )
    assert [(row["actor_key"], row["revision"]) for row in history] == [("user:" + str(actor), order["revision"])]
    sent = await orders.owner.fetchval(
        "SELECT count(*) FROM outbox WHERE envelope->>'type'='orders.intake-recorded.v1'"
    )
    assert sent == 2
    assert await counts(orders) == before
    # The job now answers the work checks, with the member who received the watch responsible for it.
    answer = await read(orders, org, headers, item)
    assert answer.status_code == 200 and answer.json()["responsible_actor_id"] == str(actor)


@pytest.mark.asyncio
async def test_two_arrivals_at_once_record_one(orders):
    org = uuid4()
    _, headers = orders.member(org)
    item = await orders.job(org, custody=False)
    answers = await asyncio.gather(*(receive(orders, org, headers, item) for _ in range(3)))
    assert sorted(answer.json()["recorded"] for answer in answers) == [False, False, True]
    assert await orders.owner.fetchval("SELECT count(*) FROM l08_intake WHERE order_id=$1", item["order"]) == 1


@pytest.mark.asyncio
async def test_only_the_jobs_own_staff_record_an_arrival(orders):
    org, other = uuid4(), uuid4()
    _, headers = orders.member(org)
    _, records_only = orders.member(org, (RECORDS,))
    _, outsider = orders.member(other)
    item = await orders.job(org, custody=False)
    assert (await receive(orders, org, records_only, item)).status_code == 403
    assert (await receive(orders, org, outsider, item)).status_code == 403
    assert code(await receive(orders, other, outsider, item)) == "job_unknown"
    assert (await receive(orders, org, headers, item, condition="   ")).status_code == 422
    assert (await receive(orders, org, headers, item, actor_id=str(uuid4()))).status_code == 422
    await orders.owner.execute("UPDATE l08_orders SET state='expired_fenced' WHERE id=$1", item["order"])
    assert code(await receive(orders, org, headers, item)) == "commitment_not_current"
    assert await orders.owner.fetchval("SELECT count(*) FROM l08_intake WHERE order_id=$1", item["order"]) == 0
