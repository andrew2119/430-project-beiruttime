"""The release routes inside Orders: only the order's assigned money operator may use them."""

from uuid import UUID

from bt_bulkheads import Unavailable
from bt_contracts_core.errors import PublicError
from bt_runtime.principal import current_principal
from fastapi import Depends, HTTPException, Request
from service_app.orders_dependencies import clients

from .contracts import Command, Context
from .journal import CURRENT_REQUEST, LiveJournal, business_answer, module
from .routes import router_for
from .service import Denied, Releases

BODY_LIMIT = 8192


async def bind_request(request: Request):
    """The journal reads the database and the other modules through the request being served."""
    CURRENT_REQUEST.set(request)


async def named_order(request):
    """Which order this call is about: from the path, the saved operation, or the command."""
    path = request.path_params
    if "order_id" in path:
        return UUID(str(path["order_id"]))
    if "operation_id" in path:
        return await request.app.state.pool.fetchval(
            "SELECT order_id FROM l24_release_bindings WHERE operation_id=$1", UUID(str(path["operation_id"])))
    body = await request.body()
    if len(body) > BODY_LIMIT:
        raise HTTPException(413, detail="release_request_too_large")
    try:
        return Command.model_validate_json(body).subject_id
    except ValueError:
        raise HTTPException(422, detail="release_request_invalid") from None


async def signed_in_operator(request: Request, _=Depends(bind_request)):
    """The signed-in marketplace operator, working for no business."""
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > BODY_LIMIT:
        raise HTTPException(401)
    # The operator is not a member of the selling business, so no business is selected at identity.
    actor = await current_principal(clients(request.app)["identity"], token, request.state.request_id)
    if isinstance(actor, Unavailable):
        raise PublicError("identity_unavailable", "Current permissions are unavailable.", status=503)
    if actor.actor.organization_id is not None or "operator" not in actor.roles:
        raise HTTPException(403, detail="release_denied")
    return actor


async def current_context(request: Request, actor=Depends(signed_in_operator)):
    denied = HTTPException(403, detail="release_denied")
    order_id = await named_order(request)
    person = actor.actor.subject_id
    # The same rule as for refunds: assigned, and neither the buyer, the seller nor in the selling business.
    assigned = module(request, "L13.journal", "refund_action.py:assigned_to")
    businesses = [grant.organization_id for grant in actor.organization_grants]
    if order_id is None or not await assigned(request.app.state.pool, order_id, person, businesses):
        raise denied
    organization = await request.app.state.pool.fetchval(
        "SELECT organization_id FROM l08_orders WHERE id=$1", order_id)
    selected = request.query_params.get("organization_id")
    if selected and selected.lower() != str(organization):
        raise denied
    return Context(actor_id=person, organization_id=organization)


# The received shop sales assigned to this operator, by the same rule as current_context.
ASSIGNED = """SELECT o.id,o.organization_id FROM l13_payment_recovery_assignments a
JOIN l08_orders o ON o.id=a.order_id JOIN l24_custody c ON c.order_id=o.id
WHERE a.operator_id=$1 AND o.order_kind='sale' AND o.organization_id IS NOT NULL
AND c.buyer_receipt_id IS NOT NULL AND o.buyer_id<>$1 AND o.seller_id<>$1
AND o.organization_id<>ALL($2::uuid[])
AND NOT EXISTS (SELECT 1 FROM l13_money_operations m WHERE m.order_id=o.id AND m.state<>'declined'
 AND m.kind IN ('release','refund'))
ORDER BY c.buyer_received_at,o.id LIMIT $3"""
ASSIGNED_LIMIT = 25

releases = Releases(LiveJournal())
router = router_for(releases, current_context)


async def shop_name(request, organization_id):
    """The selling business's public name, when identity can say it now."""
    try:
        answer, _ = await business_answer(request, organization_id)
    except (TimeoutError, ConnectionError):
        return None
    name = (answer or {}).get("public_name")
    return name if isinstance(name, str) and name.strip() else None


@router.get("/v1/releases/assigned")
async def assigned_releases(request: Request, actor=Depends(signed_in_operator)):
    """Each received shop sale this operator may release, with the preview its release would use."""
    person = actor.actor.subject_id
    businesses = [grant.organization_id for grant in actor.organization_grants]
    rows = await request.app.state.pool.fetch(ASSIGNED, person, businesses, ASSIGNED_LIMIT)
    items = []
    for row in rows:
        item = {"order_id": str(row["id"]), "shop_name": await shop_name(request, row["organization_id"]),
                "state": "unavailable", "preview": None}
        try:
            preview = await releases.current(Context(actor_id=person, organization_id=row["organization_id"]), row["id"])
            item.update(state="ready", preview=preview.model_dump(mode="json"))
        except Denied:
            # The assignment moved since the list was read.
            continue
        except (TimeoutError, ConnectionError, PublicError):
            pass
        items.append(item)
    return {"items": items}
