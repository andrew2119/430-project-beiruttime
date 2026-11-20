"""Close superseded listing reviews in their original photo generation."""
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field

from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from service_app.identity import live_actor, lock_accounts

from .possession_facts import permitted

router = APIRouter(prefix='/v1/data-requests/detached-listing-reviews')


CLOSABLE = """
    (proof->>'state'='pending'
     OR (reviewed_at IS NULL AND (
         proof->>'state' IN ('correction','suspended')
         OR (proof->>'state' IN ('approved','rejected') AND proof->>'evidence_ref'=photo_id::text)
     ))
     OR (proof->>'state'='issued' AND proof->>'evidence_ref' IS NULL))
"""


class Closure(Contract):
    operation_id: UUID
    expected_revision: int = Field(strict=True, ge=1, lt=2**53)
    reason: str = Field(min_length=10, max_length=500)


@router.get('/listings/{listing_id}')
async def pending(listing_id: UUID, request: Request, after: UUID | None = None):
    async with unit_of_work(request.app.state.pool) as tx:
        actor, _ = await live_actor(tx, request, lock=True)
        if not await permitted(tx, actor['id'], 'assign'):
            raise HTTPException(403)
        rows = await tx.fetch(f"""SELECT photo_id,(proof->>'revision')::bigint AS revision
            FROM identity_detached_listing_photos
            WHERE listing_id=$1 AND binding->>'actor_id'<>$2 AND {CLOSABLE}
            AND closed_at IS NULL AND ($3::uuid IS NULL OR photo_id>$3)
            ORDER BY photo_id LIMIT 51""", listing_id, str(actor['id']), after)
        return {'items': [dict(row) for row in rows[:50]],
                'next_cursor': rows[49]['photo_id'] if len(rows) > 50 else None}


@router.post('/{photo_id}/close')
async def close(photo_id: UUID, body: Closure, request: Request):
    if len(body.reason.strip()) < 10:
        raise HTTPException(422)
    async with unit_of_work(request.app.state.pool, lock_key='detached-review:' + str(body.operation_id)) as tx:
        actor, _ = await live_actor(tx, request)
        actor_id = actor['id']
        owner = await tx.fetchval("""SELECT (binding->>'actor_id')::uuid
            FROM identity_detached_listing_photos WHERE photo_id=$1""", photo_id)
        await lock_accounts(tx, actor_id, *([owner] if owner is not None else []))
        await live_actor(tx, request, lock=True)
        if not await permitted(tx, actor_id, 'assign') or actor_id == owner:
            raise HTTPException(403)
        previous = await tx.fetchrow("""SELECT * FROM identity_detached_listing_closures
            WHERE operation_id=$1""", body.operation_id)
        if previous:
            if (previous['actor_id'], previous['photo_id'], previous['revision'], previous['reason']) != (
                actor_id, photo_id, body.expected_revision + 1, body.reason,
            ):
                raise HTTPException(409)
            return {'revision': previous['revision'], 'closed_at': previous['closed_at']}
        closed_at = await tx.fetchval(f"""UPDATE identity_detached_listing_photos SET closed_at=clock_timestamp()
            WHERE photo_id=$1 AND binding->>'actor_id'=$2 AND {CLOSABLE}
            AND (proof->>'revision')::bigint=$3 AND closed_at IS NULL RETURNING closed_at""",
            photo_id, str(owner), body.expected_revision)
        if closed_at is None:
            raise HTTPException(409, 'Refresh the detached review.')
        revision = body.expected_revision + 1
        await tx.execute("""INSERT INTO identity_detached_listing_closures
            (operation_id,photo_id,actor_id,revision,reason,closed_at) VALUES($1,$2,$3,$4,$5,$6)""",
            body.operation_id, photo_id, actor_id, revision, body.reason, closed_at)
        return {'revision': revision, 'closed_at': closed_at}
