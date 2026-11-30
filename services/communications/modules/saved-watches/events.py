"""Catalog price and withdrawal events prompt canonical observation."""

from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

import jwt
from asyncpg import LockNotAvailableError
from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, StrictBool, StrictInt, ValidationError

from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract, EventEnvelope
from bt_events import consume
from bt_runtime.app.db import unit_of_work

from .native import watch_lock
from .store import Failure


router = APIRouter()


class Price(Contract):
    listing_id: UUID
    revision: StrictInt = Field(ge=1)


class Withdrawal(Price):
    status: Literal["withdrawn"]
    seller_id: UUID
    organization_id: UUID | None
    is_demo: StrictBool


@router.post("/internal/v1/saved-watches/price-events")
async def price(event: EventEnvelope, request: Request):
    return await receive(event, request, "catalog.listing.price-changed.v1", Price)


@router.post("/internal/v1/saved-watches/withdrawal-events")
async def withdrawal(event: EventEnvelope, request: Request):
    return await receive(event, request, "catalog.listing.withdrawn.v1", Withdrawal)


async def receive(event, request, event_type, schema):
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise HTTPException(503)
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > 8192:
        raise HTTPException(401)
    try:
        claims = jwt.decode(
            token, settings.service_auth_public_key, algorithms=["RS256"],
            issuer=settings.auth_issuer, audience="communications",
            options={"require": ["exp", "iat", "iss", "aud", "sub", "type"]},
        )
    except jwt.InvalidTokenError:
        raise HTTPException(401) from None
    if (claims["type"], claims["sub"], event.source, event.type) != ("service", "catalog", "catalog", event_type):
        raise HTTPException(403)
    try:
        data = schema.model_validate(event.data)
        watch = str(data.listing_id)
        if watch != event.subject:
            raise ValueError("Invalid subject")
    except (ValidationError, ValueError):
        raise PublicError("invalid_event", "Invalid saved-watch invalidation.", status=422) from None

    runtime = getattr(request.app.state, "saved_watches_runtime", None)
    if runtime is None:
        raise HTTPException(503)

    async def observe(tx, _event):
        advanced = await tx.fetchval(
            """INSERT INTO l22_watch_invalidations(watch,revision) VALUES($1,$2)
            ON CONFLICT(watch) DO UPDATE SET revision=excluded.revision
            WHERE l22_watch_invalidations.revision<excluded.revision RETURNING revision""",
            watch, data.revision,
        )
        if advanced is None:
            return
        saved = await tx.fetchval("SELECT EXISTS(SELECT 1 FROM l22_saves WHERE watch=$1 AND saved=1)", watch)
        if saved:
            await runtime.apply(
                tx, None, "observe", watch, datetime.now(timezone.utc).isoformat(), data.revision,
                isinstance(data, Withdrawal),
            )

    try:
        async with unit_of_work(request.app.state.pool, lock_key=watch_lock(watch)) as tx:
            accepted = await consume(tx, "communications.saved-watch-invalidations.v1", event, observe)
    except (Failure, LockNotAvailableError, TimeoutError):
        raise PublicError("observation_pending", "Current watch activity is unavailable.", status=503) from None
    return {"accepted": accepted}
