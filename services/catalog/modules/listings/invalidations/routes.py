"""Source-scoped invalidations for reads owned by Catalog and its dependencies."""

import asyncio
from uuid import UUID

import jwt
from fastapi import APIRouter, HTTPException, Request
from pydantic import ValidationError

from bt_contracts.catalog.listings.invalidations import (
    AUCTION, BUSINESS_ONBOARDED, BUSINESS_STATUS, EXPIRY, INVALIDATION_PATH, MEMBERSHIP, ORDER,
    PRIVATE_REVIEW, PRIVATE_SELLER, WATCH, Allocation, BusinessOnboarded, BusinessStatus,
    CurrentCase, CurrentMembership, CurrentOrder,
    CurrentPrivateReview, Expiry, Membership, PrivateReview, PrivateSellerReviewed,
)
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_contracts_core.models import EventEnvelope
from bt_events import consume
from bt_runtime.app.db import unit_of_work
from service_app.catalog_dependencies import service_request, upstream


router = APIRouter()
SCHEMAS = {
    EXPIRY: ("orders", Expiry, "order_id", "order"),
    PRIVATE_REVIEW: ("eligibility", PrivateReview, "case_id", "case"),
    PRIVATE_SELLER: ("identity", PrivateSellerReviewed, "subject_id", "private-review"),
    BUSINESS_ONBOARDED: ("identity", BusinessOnboarded, "business_id", "business"),
    BUSINESS_STATUS: ("identity", BusinessStatus, "business_id", "business"),
    MEMBERSHIP: ("identity", Membership, "subject_id", "membership"),
} | {kind: ("orders", Allocation, "resource_id", "watch") for kind in WATCH} | {
    kind: ("orders", Allocation, "resource_id", "order") for kind in ORDER
}


def auction_schema(request):
    for module in request.app.state.modules:
        if module.id == "L04.discovery":
            return module.load("auction_contract.py:Snapshot")
    raise HTTPException(503)


def source_registration(event):
    if event.type in AUCTION:
        return "auction", None, "id", "auction"
    return SCHEMAS.get(event.type)


def bound(event, schema, field):
    try:
        data = schema.model_validate(event.data)
        if event.subject != str(UUID(str(getattr(data, field)))):
            raise ValueError("Invalid subject")
        return data
    except ValueError:
        raise PublicError("invalid_event", "Invalid listing invalidation.", status=422) from None


def pending():
    return PublicError("invalidation_pending", "Current source facts are unavailable.", status=503)


async def recheck(request, source, stream, identifier, data):
    if stream == "auction":
        current = await upstream(request, "auction", "GET", f"/v1/auctions/{identifier}")
        try:
            current = auction_schema(request).model_validate(current)
        except ValidationError:
            raise pending() from None
        if current.id != identifier or current.listing_id != data.listing_id:
            raise pending()
        return current.revision
    if stream == "watch" or isinstance(data, Expiry):
        watch = str(data.watch_id) if isinstance(data, Expiry) else identifier
        current = await upstream(request, "orders", "GET", f"/v1/watches/{watch}/availability")
        if not isinstance(current, dict) or current.get("watch_id") != watch:
            raise pending()
        if not isinstance(data, Expiry):
            return current.get("revision")
        if (current.get("listing_id") != str(data.listing_id)
                or type(current.get("revision")) is not int or current["revision"] < data.watch_revision):
            raise pending()
    if stream == "business":
        current = await upstream(request, "identity", "GET", f"/v1/businesses/{identifier}")
        if not isinstance(current, dict) or current.get("id") != identifier:
            raise pending()
        revision = current.get("revision")
        if isinstance(data, BusinessOnboarded) and (
            current.get("kind") != data.kind or current.get("sample") is not data.sample
        ):
            raise pending()
        if isinstance(data, BusinessStatus) and revision == data.revision and current.get("state") != data.state:
            raise pending()
        return revision
    return await scoped_revision(request, source, stream, identifier, data)


async def scoped_revision(request, source, stream, identifier, data):
    prefix = "/internal/v1/listing-invalidations"
    if stream == "order":
        path, schema, binding = f"{prefix}/orders/{identifier}", CurrentOrder, {"order_id": UUID(identifier)}
        if isinstance(data, Expiry):
            binding.update(watch_id=data.watch_id, listing_id=data.listing_id)
    elif isinstance(data, PrivateReview):
        path, schema, binding = f"{prefix}/cases/{identifier}", CurrentCase, {"case_id": data.case_id}
    elif isinstance(data, PrivateSellerReviewed):
        path = f"{prefix}/subjects/{identifier}/reviews/{data.review_id}"
        schema = CurrentPrivateReview
        binding = {"subject_id": data.subject_id, "review_id": data.review_id, "application_id": data.application_id}
    else:
        path = f"{prefix}/businesses/{data.business_id}/members/{identifier}"
        schema = CurrentMembership
        binding = {"subject_id": data.subject_id, "business_id": data.business_id}
    try:
        current = schema.model_validate(await service_request(request, source, "GET", path))
    except ValidationError:
        raise pending() from None
    if any(getattr(current, field) != value for field, value in binding.items()):
        raise pending()
    if isinstance(data, PrivateSellerReviewed) and current.application_revision < data.application_revision:
        raise pending()
    return current.revision


@router.post(INVALIDATION_PATH)
async def receive(event: EventEnvelope, request: Request):
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise HTTPException(503)
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > 8192:
        raise HTTPException(401)
    try:
        claims = jwt.decode(
            token, settings.service_auth_public_key, algorithms=["RS256"], issuer=settings.auth_issuer,
            audience="catalog", options={"require": ["exp", "iat", "iss", "aud", "sub", "type"]},
        )
    except jwt.InvalidTokenError:
        raise HTTPException(401) from None
    registration = source_registration(event)
    if registration is None or (claims["type"], claims["sub"], event.source) != (
        "service", registration[0], registration[0],
    ):
        raise HTTPException(403)
    source, schema, field, stream = registration
    data = bound(event, schema or auction_schema(request), field)
    if stream == "auction" and data.server_time != event.time:
        raise PublicError("invalid_event", "Invalid listing invalidation time.", status=422)
    identifier = event.subject
    key = identifier
    if isinstance(data, Membership):
        key += ":" + str(data.business_id)
    if isinstance(data, PrivateSellerReviewed):
        key += ":" + str(data.review_id)

    pool = request.app.state.pool
    parameters = (source, stream, key)
    async def retain(tx, _event):
        try:
            async with asyncio.timeout(4):
                current_revision = await recheck(request, source, stream, identifier, data)
        except (TimeoutError, AccessDenied, PublicError):
            raise pending() from None
        if type(current_revision) is not int or current_revision < data.revision:
            raise pending()
        await tx.execute(
            """INSERT INTO catalog_listing_invalidation_revisions(source,revision_stream,resource_key,revision)
            VALUES($1,$2,$3,$4) ON CONFLICT(source,revision_stream,resource_key)
            DO UPDATE SET revision=excluded.revision
            WHERE catalog_listing_invalidation_revisions.revision<excluded.revision""",
            *parameters, current_revision,
        )

    async with unit_of_work(pool) as tx:
        accepted = await consume(tx, "catalog.listing-invalidations.v1", event, retain)
    return {"accepted": accepted}
