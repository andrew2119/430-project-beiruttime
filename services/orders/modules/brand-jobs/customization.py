"""The customization job a brand opens from a quote its buyer accepted, and its authorization to start.

Opening: the buyer asks Orders to open the job. Orders reads the accepted brand quote from Pricing as that buyer,
the brand's approval from Catalog, the grant that approval spent and the consent behind it from Eligibility, and
the people the request names from Catalog. All of them must agree and be current; nothing here is typed in by the
caller, stored from an earlier read or defaulted. The job is then allocated through Orders' own guarded steps and
waits for the buyer's held payment. One accepted quote opens one job however often it is asked, and a replacing
quote of the same request opens nothing while the earlier job can still be paid.

Authorizing: brand staff who may work on the brand's jobs ask Orders to authorize the job to start. Every
check is read again at that moment, and a job is authorized only once the buyer's money is held. A held or
unknown check is recorded with a named owner and never turns into a start. Authorizing never moves money,
never starts the work and never changes the order's own state."""
import json
import os
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated
from uuid import NAMESPACE_URL, UUID, uuid5

from bt_bulkheads import Unavailable
from bt_contracts.orders.allocation.guarded_v3 import CurrentJobDecision, JobBinding
from bt_contracts.orders.brand_jobs.contract import Command, Scope
from bt_contracts.orders.journal.v2 import AcceptedMoney
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module
from bt_runtime.principal import require_scope
from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi import Path as PathParam
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from service_app.orders_dependencies import clients, delivery_headers, principal
from service_app.orders_kernel import audit

from .routes import authorize_route, lookup_route
from .service import Coordinator

router = APIRouter(prefix="/v1/customization-jobs", tags=["brand-jobs-v1"])
WRITE = "business.jobs.write"
SOURCE = uuid5(NAMESPACE_URL, "beirut-time:orders:customization-quote-job")
DEADLINE_SECONDS = 2


def sibling(identifier, folder, reference):
    """One step owned by another module of this service."""
    return Module(
        id=identifier, root=Path(__file__).resolve().parents[1] / folder,
        routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=(),
    ).load(reference)


allocate_job = sibling("L08.allocation", "allocation", "commitment/jobs.py:allocate_job")
financial_readiness = sibling("L13.journal", "journal", "movements.py:financial_readiness")
# Another live job of this request, at any quote: still to be paid, or holding payment.
SAME_REQUEST = """SELECT 1 FROM l13_job_bindings b JOIN l08_orders o ON o.id=b.order_id
    JOIN l08_watches w ON w.id=o.watch_id
    WHERE b.binding->>'request_id'=$1 AND o.id<>$2 AND w.source_id=o.id AND w.status IN ('reserved','fenced')
    LIMIT 1"""


class Opening(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quote_id: UUID


class Authorization(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(ge=1, le=2_000_000_000)


def unavailable():
    return PublicError("job_source_unavailable", "The job's current proof could not be checked. Try again.",
                       status=503)


def jsonb(value):
    return json.loads(value) if isinstance(value, str) else value


async def fetch(request, service, path, *, headers=None, internal=False):
    """One current read: its body, None when the producer says it does not know, or a retryable refusal."""
    response = await clients(request.app)[service].request(
        "GET", path, headers={"X-Request-ID": request.state.request_id,
                              **(delivery_headers(service) if internal else headers or {})})
    if isinstance(response, Unavailable) or response.status_code >= 500:
        raise unavailable()
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code in (403, 404):
        return None
    if response.status_code != 200:
        raise unavailable()
    try:
        body = response.json()
        if not isinstance(body, dict):
            raise ValueError()
    except ValueError:
        raise unavailable() from None
    return body


def same(value, expected):
    return str(value) == str(expected)


def approved(quote, decision, bindings, quote_id):
    """The brand's approval of exactly this quote and the request revision the roles are bound to."""
    try:
        base = decision["bindings"]
        return bool(
            decision["status"] == "approved"
            and same(decision["request_id"], quote["source_id"])
            and same(base["request_id"], quote["source_id"])
            and base["request_revision"] == quote["source_revision"] == bindings["request_revision"]
            and same(base["brand_id"], quote["organization_id"])
            and same(base["subject_id"], quote["buyer_id"])
            and same(base["watch_id"], quote["watch_id"]) and same(bindings["watch_id"], quote["watch_id"])
            and same(base["assessment_id"], quote["assessment_id"])
            and base["assessment_revision"] == quote["assessment_revision"]
            and same(base["quote_id"], quote_id) and base["quote_revision"] == quote["revision"]
            and base["amount_minor"] == quote["decision"]["amounts"]["payable_minor"]
            and base["currency"] == quote["currency"] == "USD" and base["purpose"] == "brand_approval"
        )
    except (KeyError, TypeError):
        return False


def spent(grant, decision):
    """The grant that approval consumed, still unrevoked and unexpired, and the grant of record for it."""
    try:
        base = decision["bindings"]
        return bool(
            grant["executable"] is True and same(grant["id"], base["grant_id"])
            and grant["revision"] == base["grant_revision"]
            and same(grant["consumed_by"], decision["id"]) and grant["purpose"] == "brand_approval"
            and same(grant["quote_id"], base["quote_id"]) and grant["quote_revision"] == base["quote_revision"]
        )
    except (KeyError, TypeError):
        return False


def consenting(grant, decision):
    try:
        return grant["consent_status"] == "active" and grant["consent_revision"] == decision["bindings"][
            "consent_revision"]
    except (KeyError, TypeError):
        return False


def people(bindings):
    keys = ("assessor_id", "approver_id", "quality_reviewer_id")
    return all(isinstance(bindings.get(key), str) and bindings[key] for key in keys)


def money_of(quote):
    decision = quote["decision"]
    total, fee = decision["amounts"]["payable_minor"], decision["amounts"]["seller_commission_minor"]
    return AcceptedMoney(
        order_kind="customization_job", currency=quote["currency"], price_minor=total, buyer_fee_minor=0,
        seller_commission_minor=fee, seller_net_minor=decision["amounts"]["seller_net_minor"],
        shipping_minor=0, tax_minor=0, payable_minor=total, refundable_max_minor=total,
    )


def accepted(quote, quote_id, buyer):
    try:
        if UUID(quote["id"]) != quote_id or UUID(quote["buyer_id"]) != buyer or quote["kind"] != "brand":
            raise HTTPException(404)
        decision = quote["decision"]
        return bool(quote["state"] == "accepted" and decision and decision["state"] == "accepted")
    except (KeyError, TypeError, ValueError):
        raise unavailable() from None


class AcceptedJob:
    """The money the buyer accepted, and the brand's own watch row held for this one job."""

    def __init__(self, money, listing_id, sample):
        self.money, self.listing_id, self.sample = money, listing_id, sample

    async def prepare(self, tx, binding):
        # Openings of one request run one at a time, so two quotes cannot both pass the check below.
        await tx.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
                         f"l21-customization-request:{binding.request_id}")
        if await tx.fetchval(SAME_REQUEST, str(binding.request_id), binding.order_id):
            raise PublicError("job_already_open", "A customization job for this request is already open.",
                              status=409)
        # The buyer's watch, held by the brand for this job. It is never listed for sale.
        await tx.execute(
            """INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode,seller_type,
            auction_committed,is_demo) VALUES($1,$2,$3,$4,1,'fixed','brand',false,$5) ON CONFLICT(id) DO NOTHING""",
            binding.watch_id, self.listing_id, binding.actor_id, binding.organization_id, self.sample)

    async def decision(self, tx, binding, recovery=False):
        return CurrentJobDecision(
            binding=binding, state="authorized", seller_id=binding.actor_id, seller_type="brand",
            money=self.money, next_actor=binding.actor_id,
            next_review_at=datetime.now(timezone.utc) + timedelta(hours=12))


@router.post("")
async def open_job(body: Opening, request: Request):
    person = (await principal(request)).actor
    if person.organization_id is not None:
        raise AccessDenied("A buyer opens their own job")
    buyer, quote_id = person.subject_id, body.quote_id
    mine = {"Authorization": request.headers.get("Authorization", "")}
    quote = await fetch(request, "pricing", f"/v1/brand-quotes/{quote_id}", headers=mine)
    if quote is None:
        raise HTTPException(404)
    if not accepted(quote, quote_id, buyer):
        raise PublicError("quote_not_accepted", "Accept a current brand quote first.", status=409)
    pool = request.app.state.pool

    def own(item):
        return uuid5(SOURCE, f"{quote_id}:{item}")

    order_id = own("order")
    prior = await pool.fetchrow("SELECT state,order_kind FROM l08_orders WHERE id=$1", order_id)
    if prior:
        return {"order_id": str(order_id), "state": prior["state"], "created": False,
                "order_kind": prior["order_kind"]}
    try:
        organization, request_id = quote["organization_id"], quote["source_id"]
        business = await fetch(request, "identity", f"/v1/businesses/{organization}", headers=mine)
        if (business is None or business.get("id") != str(organization) or business.get("state") != "active"
                or business.get("kind") != "brand" or "customization" not in business.get("capabilities", [])):
            raise PublicError("business_unavailable", "This brand is not taking customization work right now.",
                              status=409)
        base = f"/internal/v2/customization-requests/{request_id}"
        decision = await fetch(request, "catalog", base + "/decision", internal=True)
        bindings = await fetch(request, "catalog", base + "/bindings", internal=True)
        if not decision or not bindings or not approved(quote, decision, bindings, quote_id):
            raise PublicError("approval_required", "The brand's current approval of this quote is required.",
                              status=409)
        grant = await fetch(request, "eligibility",
                            f"/internal/v1/grants/requests/{request_id}/execution?purpose=brand_approval",
                            internal=True)
        if not grant or not spent(grant, decision) or not consenting(grant, decision):
            raise PublicError("grant_required", "A current grant and consent for this approval are required.",
                              status=409)
        if not people(bindings):
            raise PublicError("assignment_required", "The brand must name its reviewers before this job opens.",
                              status=409)
        base = decision["bindings"]
        listing = uuid5(SOURCE, f"listing:{quote['watch_id']}")
        watch = uuid5(SOURCE, f"watch:{quote['watch_id']}")
        revision = await pool.fetchval("SELECT revision FROM l08_watches WHERE id=$1", watch) or 1
        binding = JobBinding(
            operation_key=f"customization-quote.{quote_id}", actor_id=quote["author_id"],
            organization_id=organization, order_id=order_id, watch_id=watch, expected_revision=revision,
            source_id=request_id, source_revision=quote["source_revision"], quote_id=quote_id,
            quote_revision=quote["revision"], policy_revision=quote["policy"]["revision"],
            order_kind="customization_job", buyer_id=buyer, request_id=request_id,
            request_revision=quote["source_revision"], assessment_id=quote["assessment_id"],
            assessment_revision=quote["assessment_revision"], consent_revision=base["consent_revision"],
            grant_id=base["grant_id"], grant_revision=base["grant_revision"],
            accepted_terms_revision=quote["revision"], accepted_line_ids=quote["decision"]["selected_line_ids"],
            total_minor=quote["decision"]["amounts"]["payable_minor"])
        authority = AcceptedJob(money_of(quote), listing, business.get("sample") is True)
    except (KeyError, TypeError, ValueError):
        raise unavailable() from None
    outcome = await allocate_job(pool, binding, request_id=request.state.request_id, authority=authority)
    if outcome["status"] != "succeeded":
        raise PublicError("job_not_opened", "The job could not be opened. Reload your jobs.", status=409)
    return {"order_id": str(order_id), "state": outcome["order"]["state"], "created": True,
            "order_kind": "customization_job"}


class Live:
    """Current producers behind the authorization steps. Nothing is cached between calls or requests."""

    def __init__(self, request, order, binding, person):
        self.request, self.order, self.binding, self.person = request, order, binding, person
        self.pool = request.app.state.pool
        self.roles = {}

    async def check_access(self, command):
        # The member was read live by the route; the buyer never authorizes their own job.
        if (command.actor_id != str(self.person.subject_id) or command.actor_id == command.subject_id
                or command.organization_id != str(self.order["organization_id"])):
            raise PermissionError()

    async def current_scope(self, command):
        order, binding, request = self.order, self.binding, self.request
        staff = {"Authorization": request.headers.get("Authorization", "")}
        try:
            quote_id = order["quote_id"]
            quote = await fetch(request, "pricing",
                                f"/v1/brand-quotes/{quote_id}?organization_id={command.organization_id}",
                                headers=staff)
            base = f"/internal/v2/customization-requests/{binding['request_id']}"
            decision = await fetch(request, "catalog", base + "/decision", internal=True)
            bindings = await fetch(request, "catalog", base + "/bindings", internal=True)
            grant = await fetch(request, "eligibility",
                                f"/internal/v1/grants/requests/{binding['request_id']}/execution"
                                "?purpose=brand_approval", internal=True)
        except PublicError as error:
            raise ConnectionError(error.code) from None
        if not quote or not decision or not bindings:
            return None
        self.roles = bindings
        async with unit_of_work(self.pool) as tx:
            state = (await financial_readiness(tx, order["id"]))["state"]
            watch = await tx.fetchrow("SELECT status,source_id FROM l08_watches WHERE id=$1", order["watch_id"])
        try:
            amounts = quote["decision"]["amounts"]
            live = approved(quote, decision, bindings, quote_id)
            grant = grant or {}
            return Scope(
                buyer_id=str(order["buyer_id"]), watch_id=str(order["watch_id"]),
                organization_id=str(order["organization_id"]), revision=bindings["request_revision"],
                quote_id=str(quote_id), quote_revision=quote["revision"],
                policy_revision=quote["policy"]["revision"], currency=quote["currency"],
                total_minor=amounts["payable_minor"], business_fee_minor=amounts["seller_commission_minor"],
                accepted=accepted(quote, quote_id, order["buyer_id"]) and quote["decision"][
                    "selected_line_ids"] == binding["accepted_line_ids"],
                authority_current=True,
                allocation_current=bool(
                    watch and watch["status"] == "reserved" and watch["source_id"] == order["id"]
                    and order["total_minor"] == amounts["payable_minor"]
                    and same(order["seller_id"], quote["author_id"])),
                paid_held=state == "paid_held", approval_current=live,
                grant_current=live and spent(grant, decision),
                consent_current=live and consenting(grant, decision),
                assignee_id=str(order["seller_id"]),
                assignee_qualified=same(order["seller_id"], quote["author_id"]) and people(bindings),
                assessor_id=str(bindings["assessor_id"]), approver_id=str(bindings["approver_id"]),
                quality_reviewer_id=str(bindings["quality_reviewer_id"]),
                eligibility_reviewer_id=str(grant.get("reviewer_id") or ""),
                source_revision=bindings["binding_revision"], order_id=str(order["id"]))
        except (KeyError, TypeError, AttributeError):
            return None

    async def authorize_once(self, command, scope):
        order_id = self.order["id"]
        async with unit_of_work(self.pool, lock_key=f"l21-job:{order_id}") as tx:
            # The readiness read locks the order, so money cannot move between this check and the receipt.
            if (await financial_readiness(tx, order_id))["state"] != "paid_held":
                return None
            watch = await tx.fetchrow("SELECT status,source_id FROM l08_watches WHERE id=$1",
                                      self.order["watch_id"])
            if not watch or watch["status"] != "reserved" or watch["source_id"] != order_id:
                return None
            row = await tx.fetchrow("SELECT * FROM l21_job_authorizations WHERE order_id=$1", order_id)
            if row and row["operation_id"] != command.operation_id:
                # One accepted scope produces one job across every action reference.
                raise PermissionError()
            if not row:
                row = await tx.fetchrow(
                    """INSERT INTO l21_job_authorizations(order_id,operation_id,job_id,assignee_id,source_revision,
                    binding) VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING *""",
                    order_id, command.operation_id, uuid5(SOURCE, f"{order_id}:job"),
                    UUID(scope.assignee_id), scope.source_revision, json.dumps(asdict(command)))
                await audit(tx, order_id, command.actor_id, "customization_job_authorized",
                            command.operation_id, scope.source_revision)
            return receipt(row)

    async def lookup_operation(self, command):
        row = await self.pool.fetchrow("SELECT * FROM l21_job_authorizations WHERE operation_id=$1",
                                       command.operation_id)
        if row is None:
            return None
        if jsonb(row["binding"]) != asdict(command):
            raise ValueError("operation_conflict")
        return receipt(row)

    async def assign_recovery(self, command):
        operator = (self.roles.get("recovery_operator_id") or os.environ.get("BT_PAYMENT_RECOVERY_OPERATOR_ID"))
        escalation = os.environ.get("BT_PAYMENT_RECOVERY_OPERATOR_ID") or operator
        if not operator or not escalation:
            raise ConnectionError("recovery_operator_unconfigured")
        await self.pool.execute(
            """INSERT INTO l21_job_recoveries(operation_id,order_id,binding,operator_id,escalation_actor_id,
            next_action) VALUES($1,$2,$3::jsonb,$4,$5,$6) ON CONFLICT(operation_id) DO NOTHING""",
            command.operation_id, self.order["id"], json.dumps(asdict(command)), str(operator), str(escalation),
            "Review the held customization job with the brand and answer the buyer")
        row = await self.pool.fetchrow("SELECT * FROM l21_job_recoveries WHERE operation_id=$1",
                                       command.operation_id)
        if jsonb(row["binding"]) != asdict(command):
            raise ValueError("operation_conflict")
        return {"operator_id": row["operator_id"], "next_action": row["next_action"],
                "escalation_actor_id": row["escalation_actor_id"],
                "opened_at": row["opened_at"].astimezone(timezone.utc).isoformat()}


def receipt(row):
    return {"state": "authorized", "job_id": str(row["job_id"]), "assignee_id": str(row["assignee_id"]),
            "binding": jsonb(row["binding"]), "source_revision": row["source_revision"]}


def authorized(command, row):
    return Coordinator.result(command, "authorized") | {
        "job_id": str(row["job_id"]), "assignee_id": str(row["assignee_id"]),
        "permitted_start_state": "requires_current_start_check"}


async def job_for(request, order_id, organization_id, permission=WRITE):
    """This brand's open customization job, answered like an unknown one for anyone else's."""
    value = await principal(request)
    require_scope(value, permission, organization_id)
    pool = request.app.state.pool
    order = await pool.fetchrow(
        "SELECT * FROM l08_orders WHERE id=$1 AND order_kind='customization_job' AND organization_id=$2",
        order_id, organization_id)
    binding = await pool.fetchval("SELECT binding FROM l13_job_bindings WHERE order_id=$1", order_id)
    if not order or binding is None:
        raise PublicError("job_unknown", "This is not one of this brand's customization jobs.", status=404)
    return value.actor, order, jsonb(binding)


def answer(status, body, order_id):
    if "state" not in body:
        raise PublicError(body["code"], body["message"]["en"], status=status)
    return JSONResponse(body | {"order_id": str(order_id)}, status_code=status)


async def conflicting(pool, command):
    """The durable answers for an action reference, and a refusal if it was used for other content."""
    for table in ("l21_job_authorizations", "l21_job_recoveries"):
        row = await pool.fetchrow(f"SELECT binding FROM {table} WHERE operation_id=$1", command.operation_id)
        if row and jsonb(row["binding"]) != asdict(command):
            raise PublicError("operation_conflict", "This action reference was used for different content.",
                              status=409)


@router.post("/{order_id}/authorize")
async def authorize(order_id: UUID, body: Authorization, request: Request,
                    organization_id: Annotated[UUID, Query()],
                    key: Annotated[str, Header(alias="Idempotency-Key", min_length=1, max_length=100)]):
    actor, order, binding = await job_for(request, order_id, organization_id)
    try:
        command = Command(
            operation_id=key, subject_id=str(order["buyer_id"]), watch_id=str(order["watch_id"]),
            actor_id=str(actor.subject_id), organization_id=str(organization_id),
            expected_revision=body.expected_revision, quote_id=str(order["quote_id"]),
            quote_revision=binding["quote_revision"], policy_revision=binding["policy_revision"])
    except ValueError:
        raise PublicError("invalid_authorization", "Check the job and revision.", status=422) from None
    pool = request.app.state.pool
    await conflicting(pool, command)
    live = Live(request, order, binding, actor)
    if str(actor.subject_id) == command.subject_id:
        raise AccessDenied("The buyer cannot authorize their own job")
    done = await pool.fetchrow("SELECT * FROM l21_job_authorizations WHERE operation_id=$1", key)
    if done:
        # A repeat answers the original effect, however the first answer was lost.
        return answer(200, authorized(command, done), order_id)
    coordinator = Coordinator(":memory:", live)
    try:
        status, result = await authorize_route(coordinator, command)
    finally:
        coordinator.close()
    return answer(status, result, order_id)


@router.get("/{order_id}/authorization/{operation_id}")
async def authorization(order_id: UUID, operation_id: Annotated[str, PathParam(min_length=1, max_length=100)],
                        request: Request, organization_id: Annotated[UUID, Query()]):
    actor, order, binding = await job_for(request, order_id, organization_id)
    pool = request.app.state.pool
    done = await pool.fetchrow("SELECT * FROM l21_job_authorizations WHERE operation_id=$1 AND order_id=$2",
                               operation_id, order_id)
    held = await pool.fetchrow("SELECT binding FROM l21_job_recoveries WHERE operation_id=$1 AND order_id=$2",
                               operation_id, order_id)
    if done:
        return answer(200, authorized(Command(**jsonb(done["binding"])), done), order_id)
    if not held:
        raise PublicError("operation_unknown", "No such action was recorded for this job.", status=404)
    command = Command(**jsonb(held["binding"]))
    if command.actor_id != str(actor.subject_id):
        raise AccessDenied("Only the member who asked sees this action")
    coordinator = Coordinator(":memory:", Live(request, order, binding, actor))
    try:
        status, result = await lookup_route(coordinator, command)
    finally:
        coordinator.close()
    return answer(status, result, order_id)
