"""Picture fingerprints for a trust reviewer's check. No picture bytes leave Catalog."""
from uuid import UUID
from fastapi import APIRouter, Request
from bt_contracts_core.errors import PublicError
from bt_runtime.principal import require_scope
from service_app.catalog_dependencies import principal

router = APIRouter(tags=['fraud-facts'])
MAX_PHOTOS = 500
# The stored detail picture is re-encoded on upload, so two uploads of one
# photograph share a fingerprint even when the sent files differed.
CURRENT = """FROM catalog_listings l
 JOIN catalog_media m ON m.listing_id=l.id AND m.id=ANY(l.photo_ids) AND m.kind='public_photo'
 JOIN catalog_media_variants v ON v.media_id=m.id AND v.variant='detail'"""
ROWS = 'SELECT m.id, l.physical_watch_id, l.owner_subject_id, sha256(v.content) AS digest ' + CURRENT


@router.get('/internal/v1/fraud-facts/listings/{listing_id}')
async def listing_facts(listing_id: UUID, request: Request):
    require_scope(await principal(request), 'moderation.review')
    async with request.app.state.pool.acquire(timeout=2) as tx:
        listing = await tx.fetchrow(
            'SELECT id,physical_watch_id,owner_subject_id,organization_id,revision '
            'FROM catalog_listings WHERE id=$1', listing_id)
        if listing is None:
            raise PublicError('not_found', 'Listing not found.', status=404)
        own = await tx.fetch(ROWS + ' WHERE l.id=$1 ORDER BY m.id LIMIT $2', listing_id, MAX_PHOTOS + 1)
        matches = await tx.fetch(
            ROWS + ' WHERE l.id<>$1 AND sha256(v.content)=ANY($2::bytea[]) ORDER BY m.id LIMIT $3',
            listing_id, [row['digest'] for row in own], MAX_PHOTOS + 1) if own else []
    rows = [*own, *matches]
    if len(rows) > MAX_PHOTOS:
        # A partial comparison would read as a clear one.
        raise PublicError('fraud_facts_too_large', 'Too many pictures to compare in one check.', status=422)
    return {
        'listing_id': str(listing['id']),
        'watch_id': str(listing['physical_watch_id']),
        'seller_id': str(listing['owner_subject_id']),
        'organization_id': str(listing['organization_id']) if listing['organization_id'] else None,
        'revision': listing['revision'],
        'photos': [{'photo_id': str(row['id']), 'normalized_hash': bytes(row['digest']).hex(),
                    'normalization_version': 'v1', 'watch_id': str(row['physical_watch_id']),
                    'seller_id': str(row['owner_subject_id'])} for row in rows],
    }
