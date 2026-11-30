"""The release routes inside Orders: only the order's assigned money operator may use them."""

from uuid import UUID

from bt_bulkheads import Unavailable
from bt_contracts_core.errors import PublicError
from bt_runtime.principal import current_principal
from fastapi import Depends, HTTPException, Request
from service_app.orders_dependencies import clients

from .contracts import Command, Context
from .journal import CURRENT_REQUEST, LiveJournal, module
from .routes import router_for
from .service import Releases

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


async def current_context(request: Request, _=Depends(bind_request)):
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > BODY_LIMIT:
        raise HTTPException(401)
    # The operator is not a member of the selling business, so no business is selected at identity.
    actor = await current_principal(clients(request.app)["identity"], token, request.state.request_id)
    if isinstance(actor, Unavailable):
        raise PublicError("identity_unavailable", "Current permissions are unavailable.", status=503)
    denied = HTTPException(403, detail="release_denied")
    if actor.actor.organization_id is not None or "operator" not in actor.roles:
        raise denied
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


router = router_for(Releases(LiveJournal()), current_context)
