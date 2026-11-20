"""Bounded retention passes independent of a person's request history."""
import json
from hashlib import sha256

from bt_runtime.app.db import unit_of_work

from .live_retention import decision, subject_has_hold
from .source import has_object_hold, lock_object, remove_object

CANDIDATES = """
    SELECT 'identity_private_evidence' AS source,e.id AS object_id,e.subject_id,NULL::text AS organization
    FROM identity_private_evidence e JOIN identity_private_evidence_generations g
        USING(application_id,submission_revision)
    WHERE (g.state IN ('approved','rejected','suspended') AND g.reviewed_at <= now()-interval '30 days')
       OR g.superseded_at <= now()-interval '30 days'
    UNION ALL
    SELECT 'identity_l19_possession_photos',f.id,f.subject_id,NULL
    FROM identity_l19_possession_photos f
    LEFT JOIN identity_data_possession_reviews r ON r.photo_id=f.id
    JOIN identity_data_possession_history h ON h.photo_id=f.id
    WHERE (r.photo_id IS NULL AND NOT h.needs_review
           AND f.submitted_at IS NULL AND f.created_at <= now()-interval '7 days')
       OR (r.final_review_at IS NULL AND h.closed_review_at<=now()-interval '30 days')
       OR (r.active_case IS FALSE AND r.final_review_at<=now()-interval '30 days')
    UNION ALL
    SELECT 'l02_listing_reviews',photo_id,(binding->>'actor_id')::uuid,binding->>'organization_id'
    FROM l02_listing_reviews WHERE photo_id IS NOT NULL AND proof->>'state' IN ('approved','rejected','suspended')
    AND (proof->>'submitted_at')::timestamptz <= now()-interval '30 days'
    UNION ALL
    SELECT 'identity_detached_listing_photos',photo_id,(binding->>'actor_id')::uuid,binding->>'organization_id'
    FROM identity_detached_listing_photos
    WHERE (proof->>'state' IN ('approved','rejected','correction','suspended') AND reviewed_at <= now()-interval '30 days')
       OR closed_at <= now()-interval '30 days'
"""


async def sweep(pool, cursor):
    async with unit_of_work(pool) as tx:
        rows = await tx.fetch(f"""SELECT * FROM ({CANDIDATES}) AS candidates
            WHERE $1::text IS NULL OR (source,object_id)>($1,$2::uuid)
            ORDER BY source,object_id LIMIT 20""", *(cursor or (None, None)))
    for row in rows:
        async with unit_of_work(pool) as tx:
            await reconcile(tx, *row)
    return (rows[-1]['source'], rows[-1]['object_id']) if len(rows) == 20 else None


async def reconcile(tx, source, object_id, subject, organization):
    await tx.fetchval('SELECT id FROM identity_accounts WHERE id=$1 FOR UPDATE', subject)
    content = await lock_object(tx, source, object_id, subject, organization)
    if content is None:
        return
    facts = await decision(tx, subject, source, object_id)
    if (facts and facts['decision'] == 'remove'
            and not await subject_has_hold(tx, subject, organization)
            and not await has_object_hold(tx, source, object_id, sha256(content).hexdigest())):
        # A bounded request pass may still be queued or scanning this scope.
        # Leave its evidence for the transaction that records the acknowledgement.
        if await tx.fetchval("""SELECT 1 FROM identity_data_requests
            WHERE scope=$1 AND body::jsonb->>'kind'='delete'
            AND body::jsonb->>'_identity_removal' IS DISTINCT FROM 'settled'
            AND coalesce(body::jsonb#>>'{domains,identity,state}', '') NOT IN ('deleted','redacted')
            LIMIT 1""", json.dumps([str(subject), str(subject), organization])):
            return
        await remove_object(tx, source, object_id, subject, organization, facts['revision'])
