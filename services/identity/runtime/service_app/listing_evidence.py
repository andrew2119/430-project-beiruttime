"""Deliver listing review evidence while the owning generation is locked."""
from uuid import UUID

from fastapi import Request
from fastapi.responses import Response

from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.app.db import unit_of_work

from service_app.identity import live_actor

PHOTO_PATH = '/v1/listing-reviews/{listing_id}/photo'


def mount_listing_evidence(app):
    module = next((item for item in app.state.modules if item.id == 'L02.private-review'), None)
    if module is None:
        return
    original = next(route for route in app.router.routes if route.path == PHOTO_PATH and 'GET' in route.methods)
    policy = module.load('listing_review.py:possession')
    restore = module.load('listing_review.py:restore')
    facts = module.load('listing_review.py:facts')
    unpack = module.load('listing_review.py:unpack')
    require_current = module.load('listing_review.py:require_current')

    async def photo(listing_id: UUID, request: Request):
        async with unit_of_work(request.app.state.pool) as tx:
            actor, _ = await live_actor(tx, request, lock=True)
            await require_current(tx, request, 'identity.private-seller.review', actor['id'])
            row = await tx.fetchrow('SELECT * FROM l02_listing_reviews WHERE listing_id=$1 FOR SHARE', listing_id)
            if not row or not row['proof']:
                raise AccessDenied('Current assignment required')
            proof = restore(row['proof'])
            try:
                policy.read_evidence(proof, facts(unpack(row['binding'])), actor['id'], reviewer_qualified=True)
            except policy.PossessionDenied:
                raise AccessDenied('Current assignment required') from None
            if row['photo'] is None:
                raise PublicError('evidence_unavailable', 'The private photo is unavailable.', status=404)
            await tx.execute('''INSERT INTO l02_listing_review_audit(listing_id,actor_id,action,revision)
                VALUES($1,$2,'photo_read',$3)''', listing_id, actor['id'], proof.revision)
            return Response(bytes(row['photo']), media_type='image/png', headers={'Cache-Control': 'no-store'})

    index = app.router.routes.index(original)
    app.router.add_api_route(PHOTO_PATH, photo, methods=['GET'], tags=original.tags, name=original.name)
    app.router.routes[index] = app.router.routes.pop()
