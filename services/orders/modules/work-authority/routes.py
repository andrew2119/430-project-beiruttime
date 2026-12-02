"""Current work authority and incident holds for accepted business jobs.

Every read and write rechecks the member's current identity and business capability, the job's
business, its accepted lines, the watch commitment, custody and held payment, within two seconds.
A member who may work on the business's jobs also records the watch's arrival here, once per job.
A hold only records that the work, the handover and the payout are held: it never moves, captures,
refunds or releases money and never calls a payment provider. Release stays Orders' own incident
resolution; there is no resume command here.
"""
import asyncio
import base64
import binascii
import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from bt_contracts.service.authorized_work.v1 import Command
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import require_scope
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module
from service_app.orders_dependencies import principal
from service_app.orders_kernel import audit, decoded

router = APIRouter(prefix="/v1/work-authority", tags=["work-authority-v1"])


def sibling(identifier, folder, reference):
    """One step owned by another module of this service."""
    return Module(
        id=identifier, root=Path(__file__).resolve().parents[1] / folder,
        routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=(),
    ).load(reference)


financial_readiness = sibling("L13.journal", "journal", "movements.py:financial_readiness")
order_event = sibling("L08.allocation", "allocation", "repository.py:event")

DEADLINE_SECONDS = 2
AUTHORITY_SECONDS = 60
PAGE = 50
WRITE = "business.jobs.write"
READ = (WRITE, "business.records.read")
HOLD_KINDS = ("loss", "damage", "material_change")  # what a business may report; consent_withdrawn is only set by a withdrawal
PENDING = ("awaiting_notification", "awaiting_payment", "payment_unknown")
COMMITTED = ("reserved", "fenced")
BINDINGS = ("source_revision", "quote_id", "quote_revision", "policy_revision")

JOB = """SELECT o.id,o.watch_id,o.organization_id,o.state,o.order_kind,o.created_at,b.binding,
    w.status AS watch_status,w.source_id AS watch_source
    FROM l08_orders o JOIN l13_job_bindings b ON b.order_id=o.id JOIN l08_watches w ON w.id=o.watch_id
    WHERE o.id=$1"""
CUSTODY = "SELECT actor_id FROM l08_intake WHERE order_id=$1 ORDER BY revision DESC LIMIT 1"


def refused(code, message, status=409):
    return PublicError(code, message, status=status)


def unavailable():
    return refused("orders_unavailable", "Orders could not confirm this job in time. Retry the same request.", 503)


def capable(actor, organization_id, permissions):
    for permission in permissions:
        try:
            require_scope(actor, permission, organization_id)
            return
        except AccessDenied:
            pass
    raise AccessDenied("Current business capability denied")


async def bounded(work):
    try:
        async with asyncio.timeout(DEADLINE_SECONDS):
            return await work
    except TimeoutError:
        raise unavailable() from None


async def payment(tx, order_id, state):
    """A held payment counts only while the journal's readiness rule still counts it: not once money is
    being returned or released, and not while any movement awaits reconciliation."""
    if state == "paid_held":
        return (await financial_readiness(tx, order_id))["state"]
    return "pending" if state in PENDING else "unpaid"


async def committed_job(db, order_id, organization_id, lock=False):
    """This business's job while the watch is still committed to it, or a typed refusal."""
    job = await db.fetchrow(JOB + (" FOR UPDATE OF o" if lock else ""), order_id)
    # Another business's job answers exactly like an unknown one.
    if not job or job["organization_id"] != organization_id:
        raise refused("job_unknown", "This job is not one of this business's accepted jobs.", 404)
    if (
        job["watch_source"] != job["id"]
        or job["watch_status"] not in COMMITTED
        or job["state"] in ("expired_fenced", "expired_released")
    ):
        raise refused("commitment_not_current", "The watch is no longer committed to this job.")
    return job


async def current_job(db, order_id, organization_id, lock=False):
    """The job row with every current fact the work depends on, or a typed refusal."""
    job = await committed_job(db, order_id, organization_id, lock)
    custody = await db.fetchval(CUSTODY, order_id)
    if custody is None:
        raise refused("custody_not_current", "The watch has not been received for this job.")
    held = await db.fetchval(
        "SELECT max(hold_revision) FROM l19_order_work_holds WHERE order_id=$1", order_id
    )
    return job, decoded(job["binding"]), custody, held


async def scoped(request, organization_id, permissions):
    actor = await principal(request)
    capable(actor, organization_id, permissions)
    return actor


@router.get("/jobs/{order_id}")
async def authority(
    order_id: UUID,
    request: Request,
    organization_id: UUID = Query(),
    use: Literal["read", "work"] = Query(default="read"),
    kind: Literal["progress", "material_change", "waiting_parts", "waiting_customer", "declined_return"]
    | None = Query(default=None),
):
    async def answer():
        actor = await scoped(request, organization_id, READ if use == "read" else (WRITE,))
        async with unit_of_work(request.app.state.pool) as tx:
            job, binding, custody, held = await current_job(tx, order_id, organization_id)
            paid = await payment(tx, order_id, job["state"])
        if use == "work" and held is not None and kind not in HOLD_KINDS:
            raise refused("work_held", "Work on this job is held until Orders resolves the incident.")
        lines = [str(line) for line in binding["accepted_line_ids"]]
        return {
            "actor_id": str(actor.actor.subject_id),
            "organization_id": str(organization_id),
            "subject_id": str(order_id),
            "watch_id": str(job["watch_id"]),
            **{name: binding[name] for name in BINDINGS},
            "accepted_line_ids": lines,
            "required_line_ids": lines,
            "responsible_actor_id": str(custody),
            "state": "authorized",
            "valid_until": (datetime.now(timezone.utc) + timedelta(seconds=AUTHORITY_SECONDS)).isoformat(),
            "custody_current": True,
            "payment_state": paid,
            "commitment_current": True,
        }

    return await bounded(answer())


class Arrival(BaseModel):
    """What the business saw when the customer's watch arrived."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    actual_watch: str = Field(min_length=1, max_length=300)
    accessories: list[Annotated[str, Field(min_length=1, max_length=200)]] = Field(default_factory=list, max_length=20)
    location: str = Field(min_length=1, max_length=200)
    condition: str = Field(min_length=1, max_length=2000)


@router.post("/jobs/{order_id}/received")
async def received(order_id: UUID, body: Arrival, request: Request, organization_id: UUID = Query()):
    """Records the watch's arrival once; asking again changes nothing. It moves no money."""

    async def apply():
        actor = (await scoped(request, organization_id, (WRITE,))).actor.subject_id
        async with unit_of_work(request.app.state.pool) as tx:
            # The order row stays locked until the record is written, so two arrivals cannot both be first.
            await committed_job(tx, order_id, organization_id, lock=True)
            answer = {"subject_id": str(order_id), "custody_current": True}
            if await tx.fetchval(CUSTODY, order_id) is not None:
                return answer | {"recorded": False}
            revision = await tx.fetchval(
                "UPDATE l08_orders SET revision=revision+1 WHERE id=$1 RETURNING revision", order_id
            )
            await tx.execute(
                """INSERT INTO l08_intake(id,order_id,actor_id,actual_watch,accessories,location,condition,
                occurred_at,revision) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,clock_timestamp(),$8)""",
                uuid4(), order_id, actor, body.actual_watch, json.dumps(body.accessories), body.location,
                body.condition, revision,
            )
            await audit(
                tx, order_id, "user:" + str(actor), "pre-release-intake", "Watch received for the job", revision
            )
            await order_event(tx, request, "intake-recorded", order_id, revision)
            return answer | {"recorded": True}

    return await bounded(apply())


def receipt(command, hold_revision):
    return {
        "actor_id": str(command.actor_id),
        "organization_id": str(command.organization_id),
        "quote_id": str(command.quote_id),
        "quote_revision": command.quote_revision,
        "policy_revision": command.policy_revision,
        "operation_id": str(command.operation_id),
        "subject_id": str(command.subject_id),
        "watch_id": str(command.watch_id),
        "source_revision": command.source_revision,
        "state": "held",
        "work_held": True,
        "handover_held": True,
        "payout_held": True,
        "invalidates_quality": True,
        "hold_revision": hold_revision,
    }


@router.post("/jobs/{order_id}/holds")
async def hold(order_id: UUID, body: Command, request: Request, organization_id: UUID = Query()):
    if body.kind not in HOLD_KINDS:
        raise refused("hold_kind", "Only a loss, damage or material change holds a job.", 422)

    async def apply():
        actor = await scoped(request, organization_id, (WRITE,))
        if (body.actor_id, body.organization_id, body.subject_id) != (
            actor.actor.subject_id, organization_id, order_id
        ):
            raise AccessDenied("Hold scope does not match the caller")
        digest = hashlib.sha256(body.model_dump_json().encode()).hexdigest()
        async with unit_of_work(request.app.state.pool, lock_key="l19-work-hold:" + str(order_id)) as tx:
            await tx.execute(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
                "l19-work-hold-operation:" + str(body.operation_id),
            )
            job, binding, _, held = await current_job(tx, order_id, organization_id, lock=True)
            previous = await tx.fetchrow(
                "SELECT order_id,digest,receipt FROM l19_order_work_holds WHERE operation_id=$1", body.operation_id
            )
            if previous:
                if previous["order_id"] != order_id or previous["digest"] != digest:
                    raise refused("hold_conflict", "This hold reference was already used for a different incident.")
                return decoded(previous["receipt"])
            if body.watch_id != job["watch_id"] or any(
                str(getattr(body, name)) != str(binding[name]) for name in BINDINGS
            ):
                raise refused("stale", "This job changed. Reload it and try again.")
            # Loss and damage are recorded whatever the payment says; a material change needs it held.
            if body.kind == "material_change" and await payment(tx, order_id, job["state"]) != "paid_held":
                raise refused("unpaid", "A material change needs the customer's payment to be held first.")
            revision = (held or 0) + 1
            value = receipt(body, revision)
            await tx.execute(
                """INSERT INTO l19_order_work_holds(operation_id,order_id,organization_id,actor_id,kind,digest,
                hold_revision,receipt) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)""",
                body.operation_id, order_id, organization_id, body.actor_id, body.kind, digest, revision,
                json.dumps(value),
            )
            await audit(
                tx, order_id, "user:" + str(body.actor_id), "work-hold",
                "Incident hold on accepted work: " + body.kind.replace("_", " "), revision,
            )
            return value

    return await bounded(apply())


def cursor_for(row):
    """The list position just after one job: pages and callers that stop part way resume from it."""
    raw = json.dumps({"at": row["created_at"].isoformat(), "id": str(row["id"])}).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def cursor_after(cursor):
    if cursor is None:
        return None
    try:
        value = json.loads(base64.urlsafe_b64decode(cursor.encode() + b"=" * (-len(cursor) % 4)))
        at = datetime.fromisoformat(value["at"])
        if at.tzinfo is None:
            raise ValueError("cursor")
        return at, UUID(value["id"])
    except (ValueError, TypeError, KeyError, binascii.Error):
        raise refused("invalid_cursor", "This page link is no longer valid. Start from the first page.", 422) from None


@router.get("/jobs")
async def jobs(
    request: Request,
    organization_id: UUID = Query(),
    limit: int = Query(default=PAGE, ge=1, le=PAGE),
    cursor: str | None = Query(default=None, max_length=200),
):
    after = cursor_after(cursor)

    async def page():
        await scoped(request, organization_id, READ)
        rows = await request.app.state.pool.fetch(
            """SELECT o.id,o.watch_id,o.order_kind,o.state,o.created_at,
            (SELECT i.id FROM l08_intake i WHERE i.order_id=o.id ORDER BY i.revision DESC LIMIT 1) AS arrival_id,
            EXISTS(SELECT 1 FROM l19_order_work_holds h WHERE h.order_id=o.id) AS held,
            (SELECT h.kind FROM l19_order_work_holds h WHERE h.order_id=o.id ORDER BY h.hold_revision DESC LIMIT 1) AS hold_kind,
            (SELECT h.created_at FROM l19_order_work_holds h WHERE h.order_id=o.id ORDER BY h.hold_revision DESC LIMIT 1) AS held_since,
            COALESCE(o.deadline<=clock_timestamp(),false) AS overdue,
            b.binding->>'request_id' AS request_id
            FROM l08_orders o JOIN l13_job_bindings b ON b.order_id=o.id
            WHERE o.organization_id=$1 AND (o.state NOT IN ('expired_fenced','expired_released')
                OR EXISTS(SELECT 1 FROM l08_intake i WHERE i.order_id=o.id))
            AND ($2::timestamptz IS NULL OR (o.created_at,o.id) < ($2,$3))
            ORDER BY o.created_at DESC,o.id DESC LIMIT $4""",
            organization_id, after and after[0], after and after[1], limit + 1,
        )
        items = []
        for row in rows[:limit]:
            # One short transaction each, so a list never holds more than one order lock.
            # Past its deadline and not yet released, a job awaits the outcome of its payment, whichever
            # side of the expiry step it is on.
            if row["state"] == "expired_fenced" or (row["state"] in PENDING and row["overdue"]):
                paid = "expired_review"
            elif row["state"] == "expired_released":
                paid = "expired"
            else:
                async with unit_of_work(request.app.state.pool) as tx:
                    paid = await payment(tx, row["id"], row["state"])
            items.append({
                "id": str(row["id"]),
                "watch_id": str(row["watch_id"]),
                "request_id": row["request_id"],
                "order_kind": row["order_kind"],
                "payment_state": paid,
                "custody": row["arrival_id"] is not None,
                **({"custody_receipt_id": str(row["arrival_id"])} if row["arrival_id"] else {}),
                "held": row["held"],
                "hold_kind": row["hold_kind"],
                "held_since": row["held_since"].isoformat() if row["held_since"] else None,
                "created_at": row["created_at"].isoformat(),
                "cursor": cursor_for(row),
            })
        return {"items": items, "next_cursor": items[-1]["cursor"] if len(rows) > limit else None}

    return await bounded(page())
