"""Owner-run colleague management for one business, with recoverable outcomes."""
import json
from uuid import UUID, uuid4
from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field
from bt_contracts.identity.businesses.current_v2 import Result, StaffCommand
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_contracts_core.models import Contract, EventEnvelope
from bt_events import enqueue
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import CurrentPrincipal
from service_app.identity import limit, live_actor, lock_accounts
from . import administration, command_receipts
from .administration import ORDINARY, AdministrationDenied
from .identity_store import sync_member
from .routes import dto
from .security import principal, require_current

router = APIRouter(tags=["business-staff"])
# Staff administration is the owner capability; colleagues hold only ordinary permissions.
OWNER = "business.staff.manage"
DENIED = "Only a current owner of this business can manage its colleagues. / يمكن لمالك حالي لهذا النشاط التجاري فقط إدارة زملائه."
REFUSALS = {
    "current_business_administrator_required": (403, DENIED),
    "wrong_business": (403, DENIED),
    "self_intervention_denied": (403, "You cannot change your own access. / لا يمكنك تغيير صلاحياتك بنفسك."),
    "privileged_membership_denied": (403, "An owner's access is changed only by the platform team. / يغيّر فريق المنصة فقط صلاحيات المالك."),
    "platform_ceiling_exceeded": (403, "This business cannot give that permission. / لا يمكن لهذا النشاط التجاري منح هذه الصلاحية."),
    "stale_revision": (409, "Reload the current record and review your changes. / أعد تحميل السجل الحالي وراجع تغييراتك."),
    "responsible_replacement_required": (409, "Select a responsible replacement before continuing. / اختر بديلًا مسؤولًا قبل المتابعة."),
    "responsibilities_unavailable": (409, "Reload the current record and review your changes. / أعد تحميل السجل الحالي وراجع تغييراتك."),
    "reason_required": (422, "A reason is required. / السبب مطلوب."),
    "invalid_transition": (422, "Choose a supported change. / اختر تغييرًا مدعومًا."),
    "permission_required": (422, "Choose at least one permission. / اختر صلاحية واحدة على الأقل."),
}


def refused(code):
    status, message = REFUSALS[code]
    return PublicError(code, message, status=status)


def ceiling(business):
    """The platform-set ordinary permissions this business's onboarded scope supports."""
    supported = set(business["capabilities"])
    return sorted(
        permission for permission in ORDINARY
        if permission != "business.stock.write" or "sales" in supported
        if permission != "business.jobs.write" or supported & {"servicing", "customization"}
    )


def member(row):
    return administration.Member(row["subject_id"], row["business_id"], frozenset(row["capabilities"]),
                                 row["revision"], row["state"])


async def current_business(tx, business_id):
    row = await tx.fetchrow(
        "SELECT id,state,kind,capabilities,revision FROM l02_businesses WHERE id=$1 FOR SHARE", business_id)
    if not row or row["state"] != "active":
        raise PublicError("business_unavailable", "An active onboarded business is required. / يلزم نشاط تجاري فعّال.",
                          status=409)
    return row


async def current_owner(tx, business_id, subject_id):
    row = await tx.fetchrow(
        """SELECT * FROM l02_memberships WHERE business_id=$1 AND subject_id=$2
        AND state='active' AND $3=ANY(capabilities)""", business_id, subject_id, OWNER)
    if not row:
        raise AccessDenied(DENIED)
    return row


@router.get("/v2/business-staff/workspaces/{business_id}")
async def workspace(business_id: UUID, request: Request, actor: CurrentPrincipal = Depends(principal),
                    page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=25)):
    async with unit_of_work(request.app.state.pool) as tx:
        await tx.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        await live_actor(tx, request)
        business = await current_business(tx, business_id)
        await current_owner(tx, business_id, actor.actor.subject_id)
        total = await tx.fetchval("SELECT count(*) FROM l02_memberships WHERE business_id=$1", business_id)
        # Names and addresses come only for this business's own members, read by its owner.
        rows = await tx.fetch(
            """SELECT m.*,a.display_name,c.email FROM l02_memberships m
            LEFT JOIN identity_accounts a ON a.id=m.subject_id
            LEFT JOIN l02_contacts c ON c.subject_id=m.subject_id AND c.email_verified_at IS NOT NULL
            WHERE m.business_id=$1 ORDER BY m.id LIMIT $2 OFFSET $3""",
            business_id, page_size, (page - 1) * page_size)
        replacements = await tx.fetch(
            """SELECT m.subject_id,m.revision,a.display_name FROM l02_memberships m
            LEFT JOIN identity_accounts a ON a.id=m.subject_id
            WHERE m.business_id=$1 AND m.state='active'
            AND 'business.jobs.write'=ANY(m.capabilities) ORDER BY m.subject_id""", business_id)
    return {
        "items": [{"subject_id": str(row["subject_id"]), "display_name": row["display_name"],
                   "email": row["email"], "revision": row["revision"], "state": row["state"],
                   "permissions": row["capabilities"], "ordinary": set(row["capabilities"]) <= ORDINARY}
                  for row in rows],
        "total": total, "page": page, "page_size": page_size,
        "organization_id": str(business_id), "actor_id": str(actor.actor.subject_id), "can_manage": True,
        "ceiling_revision": business["revision"], "ceiling": ceiling(business),
        # Business jobs are held by the business, never assigned to one colleague, so
        # no colleague change can leave an assigned job without its responsible person.
        "responsibilities_current": True, "jobs": [],
        "replacements": [{"subject_id": str(row["subject_id"]), "display_name": row["display_name"],
                          "revision": row["revision"]} for row in replacements],
    }


class PersonLookup(Contract):
    email: str = Field(min_length=3, max_length=254)


@router.post("/v2/business-staff/workspaces/{business_id}/people")
async def find_person(business_id: UUID, body: PersonLookup, request: Request,
                      actor: CurrentPrincipal = Depends(principal)):
    """Finds a person to invite by the whole email address they verified, for a current owner only."""
    async with unit_of_work(request.app.state.pool) as tx:
        person, _ = await live_actor(tx, request)
        await current_business(tx, business_id)
        await current_owner(tx, business_id, person["id"])
    # The attempt counter commits on its own, so an address that matches no one still counts.
    async with request.app.state.pool.acquire() as tx:
        await limit(tx, "business-staff-lookup:" + str(person["id"]))
    async with unit_of_work(request.app.state.pool) as tx:
        # The same match as the platform colleague lookup, so both find exactly the same people.
        # Each person's membership is read for this business only, never for any other.
        rows = await tx.fetch(
            """SELECT a.id,a.display_name,m.state,m.capabilities FROM l02_contacts c
            JOIN identity_accounts a ON a.id=c.subject_id
            LEFT JOIN l02_memberships m ON m.subject_id=a.id AND m.business_id=$2
            WHERE c.email=$1 AND c.email_verified_at IS NOT NULL AND a.status='active'
            ORDER BY a.display_name,a.id LIMIT 10""",
            body.email.strip().lower(), business_id)
    return {"items": [{"id": str(row["id"]), "display_name": row["display_name"], "membership": None
                       if row["state"] is None else {"state": row["state"],
                                                      "ordinary": set(row["capabilities"]) <= ORDINARY}}
                      for row in rows]}


@router.post("/v2/business-staff/commands")
async def staff_command(body: StaffCommand, request: Request, actor: CurrentPrincipal = Depends(principal)):
    if body.actor_id != actor.actor.subject_id:
        raise AccessDenied(DENIED)
    business_id = body.organization_id

    async def authorize(tx, command):
        await live_actor(tx, request)
        await current_business(tx, business_id)
        await current_owner(tx, business_id, command.actor_id)

    async def apply(tx, command):
        business = await current_business(tx, business_id)
        owner = await current_owner(tx, business_id, command.actor_id)
        if command.ceiling_revision != business["revision"] or command.job_revisions:
            raise refused("stale_revision")
        if command.kind == "grant" and not command.permissions:
            raise refused("permission_required")
        existing = await tx.fetchrow(
            "SELECT * FROM l02_memberships WHERE business_id=$1 AND subject_id=$2 FOR UPDATE",
            business_id, command.subject_id)
        replacement = None
        if command.replacement_id is not None:
            row = await tx.fetchrow("SELECT * FROM l02_memberships WHERE business_id=$1 AND subject_id=$2",
                                    business_id, command.replacement_id)
            if not row or row["revision"] != command.replacement_revision:
                raise refused("stale_revision")
            replacement = member(row)
        authority = administration.Administration(member(owner), business_id, True,
                                                  frozenset(ceiling(business)), business["revision"])
        try:
            result = administration.change(
                authority, command.subject_id, business_id, command.expected_revision, command.kind,
                command.permissions, command.reason, existing=member(existing) if existing else None,
                replacement=replacement, responsibilities_current=True)
        except AdministrationDenied as denied:
            raise refused(str(denied)) from None
        if existing:
            row = await tx.fetchrow(
                """UPDATE l02_memberships SET state=$2,capabilities=$3,revision=$4,changed_at=now()
                WHERE id=$1 RETURNING *""",
                existing["id"], result.member.state, sorted(result.member.permissions), result.member.revision)
        else:
            row = await tx.fetchrow(
                """INSERT INTO l02_memberships(id,business_id,subject_id,capabilities,intervention_scope)
                VALUES($1,$2,$3,$4,$5) RETURNING *""",
                uuid4(), business_id, command.subject_id, sorted(result.member.permissions),
                "Ordinary colleague permissions in this business")
        await tx.execute(
            """INSERT INTO l02_membership_history(membership_id,actor_id,revision,reason,state,snapshot)
            VALUES($1,$2,$3,$4,$5,$6::jsonb)""",
            row["id"], command.actor_id, row["revision"], result.reason, row["state"],
            json.dumps(dto(row)))
        await sync_member(tx, row, business["kind"])
        await enqueue(
            tx,
            EventEnvelope(
                type="identity.membership-changed.v1",
                source="identity",
                subject=str(row["subject_id"]),
                request_id=request.state.request_id,
                data={"subject_id": str(row["subject_id"]), "business_id": str(business_id),
                      "state": row["state"], "revision": row["revision"], "revoke_sessions": True},
            ),
            ["catalog", "service-operations", "auction"],
        )
        return Result(operation_id=command.operation_id, subject_id=row["subject_id"],
                      actor_id=command.actor_id, organization_id=business_id,
                      expected_revision=command.expected_revision, operation_state="committed",
                      state=row["state"], revision=row["revision"]).model_dump(mode="json")

    async with unit_of_work(request.app.state.pool) as tx:
        await tx.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
                         "l02.business-target:" + str(business_id))
        await lock_accounts(tx, body.actor_id, body.subject_id)
        try:
            return await command_receipts.execute(tx, body, authorize=authorize, apply=apply)
        except command_receipts.ReceiptConflict:
            raise PublicError("operation_conflict", "This action reference was already used for a different "
                              "change. Start the change again. / استُخدم مرجع هذا الإجراء لتغيير مختلف. ابدأ التغيير من جديد.",
                              status=409) from None


@router.get("/v2/business-operations/{operation_id}")
async def operation_outcome(operation_id: UUID, request: Request, actor: CurrentPrincipal = Depends(principal)):
    """How an earlier business action ended, for a current owner of that business or the platform team."""
    async with unit_of_work(request.app.state.pool) as tx:
        await tx.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        person, _ = await live_actor(tx, request)
        platform = "identity.membership.manage" in actor.permissions
        if platform:
            await require_current(tx, request, "identity.membership.manage", person["id"])
        rows = await tx.fetch(
            """SELECT r.result FROM l20_business_command_receipts r
            WHERE r.operation_id=$1 AND ($3 OR EXISTS (
              SELECT 1 FROM l02_memberships m JOIN l02_businesses b ON b.id=m.business_id
              WHERE m.business_id=r.business_id AND m.subject_id=$2 AND m.state='active'
              AND $4=ANY(m.capabilities) AND b.state='active'))
            LIMIT 2""",
            operation_id, person["id"], platform, OWNER)
    if len(rows) != 1:
        raise PublicError(
            "not_found",
            "No finished action has this reference yet. Retry the same action to complete it. / "
            "لا يوجد إجراء مكتمل بهذا المرجع بعد. أعد محاولة الإجراء نفسه لإكماله.",
            status=404)
    result = rows[0]["result"]
    return json.loads(result) if isinstance(result, str) else result
