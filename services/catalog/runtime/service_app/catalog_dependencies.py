"""Per-upstream bulkheads. No fixture transport is enabled in the runtime."""

import os
import asyncio
import logging
import time
import jwt
from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts_core.errors import AccessDenied, PublicError
from uuid import UUID
from bt_runtime.principal import CurrentPrincipal, current_principal, require_scope


logger = logging.getLogger("beirut_time")
PUBLICATION_FAILURE_CODES = frozenset({
    "identity_unavailable", "pricing_unavailable", "orders_unavailable",
    "publication_review_pending", "registration_pending",
})


def publication_step(request, phase, upstream=None):
    request.state.catalog_publication = {"phase": phase, "upstream": upstream,
                                         "upstream_http_status": None, "failure": None}


def observe_publication_upstream(request, dependency, result=None, *, failure=None):
    trace = getattr(getattr(request, "state", None), "catalog_publication", None)
    if trace is None or trace["upstream"] != dependency:
        return
    if result is not None:
        trace["upstream_http_status"] = result.status_code
        if isinstance(result, Unavailable):
            trace["failure"] = result.reason
    if failure is not None:
        trace["failure"] = failure


def log_publication_failure(request, status, code=None):
    if status != 429 and status < 500:
        return
    trace = request.state.catalog_publication
    logger.warning("catalog.publication.failed", extra={"fields": {
        "status": status, "phase": trace["phase"], "upstream": trace["upstream"],
        "upstream_http_status": trace["upstream_http_status"],
        "category": trace["failure"] or (code if code in PUBLICATION_FAILURE_CODES else "internal"),
    }})


def clients(app):
    # A page opens several reads together (every request card reads its decision and readiness at once),
    # so a call that finds all four places taken waits briefly in line instead of being turned away.
    if not hasattr(app.state, "catalog_clients"):
        app.state.catalog_clients = {
            name: DependencyClient(
                name, os.getenv(f"BT_{name.upper().replace('-', '_')}_URL", os.getenv(f"{name.upper().replace('-', '_')}_URL", f"http://{name}:8000")), timeout=2.5, concurrency=4,
                queue_limit=64, queue_wait=1.0,
            )
            for name in ("identity", "pricing", "orders", "auction", "communications", "trust", "service-operations", "eligibility")
        }
    return app.state.catalog_clients


async def manage_clients(app, stop):
    owned = clients(app)
    try:
        await stop.wait()
    finally:
        await asyncio.gather(*(client.aclose() for client in owned.values()))


async def shared(app, key, call):
    """Identical reads in flight together share one call to the peer, so a page that opens many cards
    at once asks Identity once for what is the same question. Nothing is kept after the answer, and
    nothing is retried: a caller that arrives later asks again."""
    flights = getattr(app.state, "catalog_flights", None)
    if flights is None:
        flights = app.state.catalog_flights = {}
    flight = flights.get(key)
    if flight is None:
        flight = flights[key] = asyncio.ensure_future(call())
        flight.add_done_callback(lambda _: flights.pop(key, None))
    return await asyncio.shield(flight)


async def principal(request):
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer ") or len(auth) > 8192:
        raise PublicError("unauthorized", "Sign in to continue.", status=401)
    selected = request.query_params.get("organization_id")
    if selected:
        try:
            selected = str(UUID(selected))
        except ValueError:
            raise PublicError("invalid_organization", "Choose a valid organization.", status=422) from None
        response = await shared(request.app, ("identity", "principal", auth, selected), lambda: clients(request.app)["identity"].request(
            "GET",
            "/internal/v1/principal",
            params={"organization_id": selected},
            headers={"Authorization": auth, "X-Request-ID": request.state.request_id},
        ))
        observe_publication_upstream(request, "identity", response)
        if isinstance(response, Unavailable):
            result = response
        else:
            if response.status_code == 401:
                raise PublicError("unauthorized", "Sign in to continue.", status=401)
            if response.status_code != 200:
                raise AccessDenied("Current organization could not be established")
            result = CurrentPrincipal.model_validate(response.json())
            if str(result.actor.organization_id) != selected:
                raise AccessDenied("Organization selection differs")
    else:
        result = await current_principal(clients(request.app)["identity"], auth[7:], request.state.request_id)
    if isinstance(result, Unavailable):
        observe_publication_upstream(request, "identity", result)
        raise PublicError("identity_unavailable", "Identity is temporarily unavailable.", status=503)
    return result


SELLING = ("business.stock.write", "identity.listings.publish")


def selling_businesses(person):
    """The businesses this person may sell for, from Identity's own grants."""
    return sorted({grant.organization_id for grant in person.organization_grants
                   if grant.organization_id in person.organizations
                   and all(permission in grant.permissions for permission in SELLING)}, key=str)


def act_for_business(person):
    """A person with no personal selling approval sells for their one selling business."""
    if person.actor.organization_id or "identity.listings.publish" in person.permissions:
        return
    businesses = selling_businesses(person)
    if len(businesses) == 1:
        # Identity's principal for a named business is this same projection with that
        # business set (`/internal/v1/principal?organization_id=`), so no second read is needed.
        person.actor.organization_id = businesses[0]
    elif businesses:
        raise PublicError("seller_scope_required", "Choose which business you are selling for.", status=409,
                          details={"organizations": [str(business) for business in businesses]})


def seller_scope(person, permission=None):
    act_for_business(person)
    org = person.actor.organization_id
    if org:
        require_scope(person, "business.stock.write", org)
        if permission:
            require_scope(person, permission, org)
        # Resolve official kind from Identity's public business DTO, not a job title.
        return None
    # Any signed-in individual may prepare a private draft; publication alone
    # requires current private-seller approval from Identity.
    if permission:
        require_scope(person, permission)
    return "private"


def assert_owner(row, person):
    if row is None:
        raise PublicError("not_found", "Listing not found.", status=404)
    if row["organization_id"]:
        if row["organization_id"] != person.actor.organization_id:
            raise AccessDenied("Organization scope differs")
        require_scope(person, "business.stock.write", row["organization_id"])
    elif row["owner_subject_id"] != person.actor.subject_id or person.actor.organization_id:
        raise AccessDenied("Listing ownership differs")


def error_prefix(dependency):
    # Public error codes allow no hyphen, so "service-operations" becomes service_operations.
    return dependency.replace("-", "_")


async def service_request(request, dependency, method, path, **kwargs):
    prefix = error_prefix(dependency)
    signing = os.getenv("BT_SERVICE_AUTH_PRIVATE_KEY")
    if not signing:
        observe_publication_upstream(request, dependency, failure="service_signing_unavailable")
        raise PublicError(
            f"{prefix}_unavailable",
            "A required service is temporarily unavailable. Retry this operation.",
            status=503,
        )
    now = int(time.time())
    try:
        token = jwt.encode(
            {
                "sub": "catalog",
                "type": "service",
                "iss": request.app.state.settings.auth_issuer,
                "aud": dependency,
                "iat": now,
                "exp": now + 60,
            },
            signing,
            algorithm="RS256",
        )
    except (jwt.PyJWTError, ValueError):
        observe_publication_upstream(request, dependency, failure="service_signing_failed")
        raise
    return await upstream(
        request,
        dependency,
        method,
        path,
        headers={"Authorization": "Bearer " + token, **kwargs.pop("headers", {})},
        **kwargs,
    )


async def upstream(request, dependency, method, path, *, absent_route_unavailable=False, **kwargs):
    # Callers can opt to fail closed as unavailable on 404/405 when no prerequisite
    # facts can be bound, whether the route is absent or the record no longer exists.
    prefix = error_prefix(dependency)
    # Pricing quotes belong to the acting human's personal context, even when
    # that human is preparing an authorized organization's listing.
    if dependency != "pricing" and request.query_params.get("organization_id"):
        kwargs.setdefault("params", {"organization_id": request.query_params["organization_id"]})
    headers = {
        "Authorization": request.headers.get("Authorization", ""),
        "X-Request-ID": request.state.request_id,
        **kwargs.pop("headers", {}),
    }
    ask = lambda: clients(request.app)[dependency].request(method, path, headers=headers, **kwargs)
    if dependency == "identity" and method == "GET":
        key = ("identity", path, headers["Authorization"], tuple(sorted((kwargs.get("params") or {}).items())))
        result = await shared(request.app, key, ask)
    else:
        result = await ask()
    observe_publication_upstream(request, dependency, result)
    if isinstance(result, Unavailable):
        raise PublicError(
            f"{prefix}_unavailable",
            "A required service is temporarily unavailable. Retry this operation.",
            status=503,
        )
    if result.status_code == 401:
        raise PublicError("unauthorized", "Sign in to continue.", status=401)
    if result.status_code == 403:
        raise AccessDenied("Upstream denied current scope")
    if result.status_code >= 500:
        observe_publication_upstream(request, dependency, failure="upstream")
        raise PublicError(f"{prefix}_unavailable", "A required service is temporarily unavailable.", status=503)
    if absent_route_unavailable and result.status_code in (404, 405):
        raise PublicError(
            f"{prefix}_unavailable",
            "A required service is temporarily unavailable. Retry this operation.",
            status=503,
        )
    if result.status_code >= 400:
        raise PublicError(f"{prefix}_denied", "A required prerequisite was not accepted.", status=409)
    try:
        return result.json()
    except ValueError:
        observe_publication_upstream(request, dependency, failure="invalid_response")
        raise PublicError(
            f"{prefix}_unavailable", "A required service returned an invalid response.", status=503
        ) from None
