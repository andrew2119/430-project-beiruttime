"""A brand's customization job opens from an accepted quote and is authorized only on current proof.

Made on an isolated Orders database. Every other service is answered by a stand-in that serves only what the real
producer serves (Pricing's quote, Catalog's approval and bindings, Eligibility's grant, Identity's principal), so
each check below is a real read at the moment of the call and none is a stored or typed-in answer.
"""
import json
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

WRITE = "business.jobs.write"
ROWS = ("l08_watches", "l08_orders", "l13_job_bindings", "l13_payment_notices", "l21_job_authorizations",
        "l21_job_recoveries")
PEERS = ("identity", "pricing", "catalog", "eligibility", "communications")


class Case:
    """One customization request and everything its producers currently say about it."""

    def __init__(self, brand, buyer):
        self.brand, self.buyer = brand, buyer
        self.request, self.quote, self.assessment, self.line = (uuid4() for _ in range(4))
        self.watch, self.grant, self.decision = uuid4(), uuid4(), uuid4()
        self.author, self.assessor, self.approver, self.quality, self.reviewer, self.recovery = (
            uuid4() for _ in range(6))
        self.revision, self.binding_revision, self.quote_revision = 2, 3, 1
        self.quote_body = {
            "id": str(self.quote), "revision": 1, "kind": "brand", "currency": "USD", "buyer_id": str(buyer),
            "organization_id": str(brand), "author_id": str(self.author), "source_id": str(self.request),
            "source_revision": 2, "assessment_id": str(self.assessment), "assessment_revision": 1,
            "policy": {"revision": 2}, "state": "issued", "decision": None, "watch_id": str(self.watch),
        }
        self.accepted = {"state": "accepted", "decision": {
            "state": "accepted", "selected_line_ids": [str(self.line)],
            "amounts": {"payable_minor": 20000, "seller_commission_minor": 1000, "seller_net_minor": 19000},
            "accepted_fee_lines": {"assessment": False, "return_transport": False},
        }}
        self.approval = {
            "id": str(self.decision), "operation_id": str(self.decision), "status": "approved",
            "request_id": str(self.request), "request_revision": 2, "brand_id": str(brand),
            "execution_authority": False,
            "bindings": {
                "request_id": str(self.request), "request_revision": 2, "brand_id": str(brand),
                "subject_id": str(buyer), "watch_id": str(self.watch), "approver_id": str(self.approver),
                "assessment_id": str(self.assessment), "assessment_revision": 1, "quote_id": str(self.quote),
                "quote_revision": 1, "grant_id": str(self.grant), "grant_revision": 1, "amount_minor": 20000,
                "currency": "USD", "purpose": "brand_approval", "consent_revision": 1, "assignment_revision": 1,
            },
        }
        self.grant_body = {
            "id": str(self.grant), "revision": 1, "request_id": str(self.request), "request_revision": 2,
            "brand_id": str(brand), "subject_id": str(buyer), "watch_id": str(self.watch),
            "purpose": "brand_approval", "quote_id": str(self.quote), "quote_revision": 1, "amount_minor": 20000,
            "currency": "USD", "status": "consumed", "current": False, "executable": True,
            "consumed_by": str(self.decision), "reviewer_id": str(self.reviewer), "consent_status": "active",
            "consent_revision": 1, "expires_at": "2099-01-01T00:00:00+00:00", "revoked_at": None,
        }

    def bindings(self):
        return {
            "request_id": str(self.request), "request_revision": self.revision,
            "binding_revision": self.binding_revision, "watch_id": str(self.watch),
            "assessor_id": str(self.assessor), "approver_id": str(self.approver),
            "quality_reviewer_id": str(self.quality), "recovery_operator_id": str(self.recovery),
        }


@pytest.fixture
async def world(database_access, monkeypatch):
    monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", rsa.generate_private_key(
        public_exponent=65537, key_size=2048).private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption()).decode())
    app = create_app(Settings(database_url=database_access.runtime_url, service_name="orders"))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    brand, rival, buyer, other, staff, bystander, outsider = (uuid4() for _ in range(7))
    shop = {"id": str(brand), "kind": "brand", "capabilities": ["customization"], "state": "active", "sample": True}
    cases, down = {}, set()
    people = {"Bearer buyer": (buyer, None), "Bearer other": (other, None),
              "Bearer staff": (staff, brand), "Bearer bystander": (bystander, brand),
              "Bearer outsider": (outsider, rival)}

    def peers(request):
        service, path = request.url.host, request.url.path
        if service in down:
            return httpx.Response(503)
        if path == "/internal/v1/principal":
            who = people.get(request.headers.get("Authorization"))
            if who is None:
                return httpx.Response(401)
            selected = request.url.params.get("organization_id")
            member = who[1] is not None and selected == str(who[1])
            if selected and not member:
                return httpx.Response(403)
            grants = [{"organization_id": str(who[1]), "permissions": [WRITE] if who[0] != bystander else [],
                       "roles": []}] if member else []
            return httpx.Response(200, json={
                "actor": {"subject_id": str(who[0]), "session_id": "proof", "organization_id": selected},
                "roles": [], "permissions": [], "organizations": [str(who[1])] if member else [],
                "organization_grants": grants,
            })
        if path == f"/v1/businesses/{brand}":
            return httpx.Response(200, json=shop)
        for case in cases.values():
            if path == f"/v1/brand-quotes/{case.quote}":
                who = people.get(request.headers.get("Authorization"))
                if who is None:
                    return httpx.Response(401)
                if who[0] not in (case.buyer, staff, bystander):
                    return httpx.Response(404)
                return httpx.Response(200, json=case.quote_body)
            if path == f"/internal/v2/customization-requests/{case.request}/decision":
                return httpx.Response(200, json=case.approval)
            if path == f"/internal/v2/customization-requests/{case.request}/bindings":
                return httpx.Response(200, json=case.bindings())
            if path == f"/internal/v1/grants/requests/{case.request}/execution":
                assert request.url.params["purpose"] == "brand_approval"
                return httpx.Response(200, json=case.grant_body)
        return httpx.Response(404)

    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(peers)) for name in PEERS}
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")

    class World:
        pass

    w = World()
    w.client, w.owner, w.cases, w.down, w.shop = client, owner, cases, down, shop
    w.brand, w.rival, w.buyer = brand, rival, buyer

    def new_case(**quote):
        case = Case(brand, buyer)
        case.quote_body = case.quote_body | quote
        cases[case.quote] = case
        return case

    async def open_job(case, who="buyer", **params):
        return await client.post("/v1/customization-jobs", json={"quote_id": str(case.quote)}, params=params,
                                 headers={"Authorization": "Bearer " + who})

    async def authorize(order, key, who="staff", revision=2, organization=None, **headers):
        return await client.post(
            f"/v1/customization-jobs/{order}/authorize", json={"expected_revision": revision},
            params={"organization_id": str(organization or brand)},
            headers={"Authorization": "Bearer " + who, "Idempotency-Key": key, **headers})

    async def lookup(order, key, who="staff"):
        return await client.get(f"/v1/customization-jobs/{order}/authorization/{key}",
                                params={"organization_id": str(brand)}, headers={"Authorization": "Bearer " + who})

    async def counts():
        return {table: await owner.fetchval(f"SELECT count(*) FROM {table}") for table in ROWS}

    async def pay(order):
        """A real held payment: a confirmed attempt and its exactly balanced journal group."""
        attempt, group = uuid4(), uuid4()
        async with owner.transaction():
            await owner.execute("""INSERT INTO l13_payment_recovery_assignments(order_id,operator_id)
                VALUES($1::uuid,$2) ON CONFLICT DO NOTHING""", order, uuid4())
            await owner.execute("""INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,
                currency,total_minor,route,reference,state) SELECT $2,id,buyer_id,quote_id,1,currency,total_minor,
                'card',$3,'confirmed' FROM l08_orders WHERE id=$1::uuid""", order, attempt, "proof-" + str(attempt))
            await owner.execute("""INSERT INTO l13_journal_groups(id,order_id,attempt_id,currency,total_minor)
                SELECT $2,id,$3,currency,total_minor FROM l08_orders WHERE id=$1::uuid""", order, group, attempt)
            await owner.execute("""INSERT INTO l13_journal_entries(group_id,account,amount_minor)
                VALUES($1,'simulated_clearing',20000),($1,'buyer_held',-20000)""", group)
            await owner.execute("UPDATE l08_orders SET state='paid_held' WHERE id=$1::uuid", order)

    w.new_case, w.open, w.authorize, w.lookup, w.counts, w.pay = new_case, open_job, authorize, lookup, counts, pay
    try:
        yield w
    finally:
        await client.aclose()
        for value in app.state.allocation_clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()


def refused(response, status, code):
    assert (response.status_code, response.json()["error"]["code"]) == (status, code), response.text


@pytest.mark.asyncio
async def test_an_accepted_and_approved_quote_opens_one_customization_job(world):
    w = world
    case = w.new_case()
    before = await w.counts()
    refused(await w.open(case), 409, "quote_not_accepted")
    case.quote_body.update(case.accepted)
    assert (await w.open(case, "other")).status_code == 404
    assert (await w.open(case, "nobody")).status_code == 401
    assert (await w.open(case, organization_id=str(w.brand))).status_code == 403
    w.shop["state"] = "revoked"
    refused(await w.open(case), 409, "business_unavailable")
    w.shop.update(state="active", capabilities=["sales"])
    refused(await w.open(case), 409, "business_unavailable")
    w.shop["capabilities"] = ["customization"]

    # The brand's approval is read live, and only an approval of this exact quote and request counts.
    case.approval["status"] = "pending"
    refused(await w.open(case), 409, "approval_required")
    case.approval["status"] = "approved"
    case.approval["bindings"]["quote_revision"] = 2
    refused(await w.open(case), 409, "approval_required")
    case.approval["bindings"]["quote_revision"] = 1
    case.revision = 3
    refused(await w.open(case), 409, "approval_required")
    case.revision = 2
    # The grant that approval spent, and the consent it rests on.
    case.grant_body["executable"] = False
    refused(await w.open(case), 409, "grant_required")
    case.grant_body.update(executable=True, consent_status="withdrawn")
    refused(await w.open(case), 409, "grant_required")
    case.grant_body.update(consent_status="active", consumed_by=str(uuid4()))
    refused(await w.open(case), 409, "grant_required")
    case.grant_body["consumed_by"] = str(case.decision)
    # The people the request names.
    case.bindings = lambda original=case.bindings: original() | {"quality_reviewer_id": None}
    refused(await w.open(case), 409, "assignment_required")
    del case.bindings
    for unavailable in ("pricing", "catalog", "eligibility"):
        w.down.add(unavailable)
        refused(await w.open(case), 503, "job_source_unavailable")
        w.down.discard(unavailable)
    assert await w.counts() == before

    opened = await w.open(case)
    assert opened.status_code == 200, opened.text
    assert opened.json() == {"order_id": opened.json()["order_id"], "state": "awaiting_notification",
                             "created": True, "order_kind": "customization_job"}
    order = await w.owner.fetchrow(
        """SELECT o.buyer_id,o.seller_id,o.organization_id,o.order_kind,o.total_minor,o.quote_id,o.is_demo,
        w.status AS watch_status FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id WHERE o.id=$1::uuid""",
        opened.json()["order_id"])
    assert dict(order) == {
        "buyer_id": w.buyer, "seller_id": case.author, "organization_id": w.brand,
        "order_kind": "customization_job", "total_minor": 20000, "quote_id": case.quote, "is_demo": True,
        "watch_status": "reserved",
    }
    binding = json.loads(await w.owner.fetchval(
        "SELECT binding FROM l13_job_bindings WHERE order_id=$1::uuid", opened.json()["order_id"]))
    assert (binding["request_id"], binding["request_revision"], binding["grant_id"], binding["consent_revision"],
            binding["assessment_id"], binding["accepted_line_ids"], binding["order_kind"]) == (
        str(case.request), 2, str(case.grant), 1, str(case.assessment), [str(case.line)], "customization_job")
    made = await w.counts()
    assert made["l13_job_bindings"] == before["l13_job_bindings"] + 1
    assert made["l13_payment_notices"] == before["l13_payment_notices"] + 1
    # Opening a job writes no money and no authorization.
    assert made["l21_job_authorizations"] == before["l21_job_authorizations"]

    # Asking again answers the same order even after the approval moved on.
    case.approval["status"] = "rejected"
    again = await w.open(case)
    assert again.json() == opened.json() | {"created": False}
    assert await w.counts() == made
    case.approval["status"] = "approved"

    # A replacing quote of the same request opens nothing while that job can still be paid.
    second = w.new_case(id=str(uuid4()), revision=2)
    second.request, second.quote = case.request, uuid4()
    second.quote_body.update(id=str(second.quote), revision=2, source_id=str(case.request), **case.accepted)
    second.approval = case.approval | {"bindings": case.approval["bindings"] | {
        "quote_id": str(second.quote), "quote_revision": 2}}
    second.grant_body = case.grant_body | {"quote_id": str(second.quote), "quote_revision": 2}
    refused(await w.open(second), 409, "job_already_open")
    assert await w.counts() == made


@pytest.mark.asyncio
async def test_a_job_is_authorized_only_after_money_is_held_and_every_current_check_holds(world):
    w = world
    case = w.new_case()
    case.quote_body.update(case.accepted)
    order = (await w.open(case)).json()["order_id"]
    key = "authorize-" + str(uuid4())

    # Before the buyer's money is held nothing is authorized, and a named person owns the next step.
    waiting = await w.authorize(order, key)
    assert waiting.status_code == 202, waiting.text
    body = waiting.json()
    assert (body["state"], body["pending_reason"], body["next_actor"]) == (
        "pending", "prerequisites", str(case.recovery))
    assert body["order_id"] == order and "job_id" not in body
    assert (await w.lookup(order, key)).json() == body
    assert await w.owner.fetchval("SELECT count(*) FROM l21_job_authorizations") == 0

    # Who may ask: this brand's staff holding the jobs permission, never the buyer or another brand.
    assert (await w.authorize(order, key, "nobody")).status_code == 401
    assert (await w.authorize(order, key, "buyer", organization=w.brand)).status_code == 403
    assert (await w.authorize(order, key, "bystander")).status_code == 403
    assert (await w.authorize(order, key, "outsider", organization=w.rival)).status_code == 404
    assert (await w.authorize(str(uuid4()), key)).status_code == 404

    await w.pay(order)
    # Each current fact is read again at this moment; a changed one holds the job with a named owner.
    for change, undo, reason in (
        (lambda: case.approval.update(status="rejected"), lambda: case.approval.update(status="approved"),
         "execution_grant"),
        (lambda: case.grant_body.update(executable=False), lambda: case.grant_body.update(executable=True),
         "execution_grant"),
        (lambda: case.grant_body.update(consent_status="withdrawn"),
         lambda: case.grant_body.update(consent_status="active"), "execution_grant"),
        (lambda: setattr(case, "quality", case.assessor), lambda: setattr(case, "quality", uuid4()),
         "independence"),
        (lambda: setattr(case, "reviewer", w.buyer), lambda: setattr(case, "reviewer", uuid4()), "independence"),
        (lambda: setattr(case, "approver", case.reviewer), lambda: setattr(case, "approver", uuid4()),
         "independence"),
    ):
        change()
        case.grant_body["reviewer_id"] = str(case.reviewer)
        held = await w.authorize(order, key)
        assert (held.status_code, held.json()["state"], held.json()["pending_reason"]) == (202, "pending", reason), (
            held.text)
        undo()
        case.grant_body["reviewer_id"] = str(case.reviewer)
    case.revision = 3
    assert (await w.authorize(order, key)).status_code == 409
    case.revision = 2
    case.approval["bindings"]["quote_revision"] = 5
    assert (await w.authorize(order, key)).json()["pending_reason"] == "execution_grant"
    case.approval["bindings"]["quote_revision"] = 1
    case.accepted["decision"]["amounts"]["seller_commission_minor"] = 999
    case.quote_body.update(case.accepted)
    denied = await w.authorize(order, key)
    assert (denied.status_code, denied.json()["state"], denied.json()["pending_reason"]) == (403, "denied", "economics")
    case.accepted["decision"]["amounts"]["seller_commission_minor"] = 1000
    case.quote_body.update(case.accepted)
    w.down.add("eligibility")
    assert (await w.authorize(order, key)).json()["pending_reason"] == "reconcile"
    w.down.discard("eligibility")
    assert await w.owner.fetchval("SELECT count(*) FROM l21_job_authorizations") == 0

    done = await w.authorize(order, key)
    assert done.status_code == 200, done.text
    result = done.json()
    assert (result["state"], result["permitted_start_state"], result["assignee_id"], result["order_id"]) == (
        "authorized", "requires_current_start_check", str(case.author), order)
    assert result["job_id"]
    # Authorized never starts work, never moves money and never changes the order's own state.
    assert await w.owner.fetchval("SELECT state FROM l08_orders WHERE id=$1::uuid", order) == "paid_held"
    assert await w.owner.fetchval("SELECT count(*) FROM l21_job_authorizations") == 1

    # The same action reference answers the original effect, however often it is asked.
    again = await w.authorize(order, key)
    assert again.status_code == 200 and again.json()["job_id"] == result["job_id"]
    assert (await w.lookup(order, key)).json()["job_id"] == result["job_id"]
    assert await w.owner.fetchval("SELECT count(*) FROM l21_job_authorizations") == 1
    # A reference reused for different content is a conflict; another reference never makes a second job.
    refused(await w.authorize(order, key, revision=3), 409, "operation_conflict")
    assert (await w.authorize(order, "another-" + str(uuid4()))).status_code == 403
    assert await w.owner.fetchval("SELECT count(*) FROM l21_job_authorizations") == 1
