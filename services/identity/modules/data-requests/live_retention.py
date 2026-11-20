"""Evaluate the owning review records while their transaction locks are held."""
from datetime import datetime, timedelta, timezone
from uuid import UUID

from .policy import DOMAINS
from .store import parse


def deletion_due(body, now):
    receipts = body['domains']
    return (body['kind'] == 'delete' and now >= parse(body['due_at'])
            and all(not receipt['reasons'] or audit_only(receipt) for receipt in receipts.values())
            and all(domain in receipts and (
                receipts[domain]['state'] in {'deleted', 'redacted'} or audit_only(receipts[domain])
            ) for domain in DOMAINS if domain != 'identity'))


def audit_only(receipt):
    return receipt['state'] == 'retained' and receipt['reasons'] == ['audit']


async def active_case(tx, subject):
    return await tx.fetchval('SELECT identity_data_active_possession_case($1)', UUID(str(subject)))


async def subject_has_hold(tx, subject, organization):
    return await tx.fetchval('SELECT identity_data_subject_has_hold($1,$2)',
                             UUID(str(subject)), organization)



async def subject_has_source_hold(tx, subject, organization):
    return await tx.fetchval('SELECT identity_data_subject_has_source_hold($1,$2)',
                             UUID(str(subject)), organization)


async def decision(tx, subject, source, object_id):
    subject = UUID(str(subject))
    now = datetime.now(timezone.utc)
    if source == 'identity_private_evidence':
        record = await tx.fetchrow("""SELECT
            CASE WHEN g.superseded_at IS NOT NULL THEN 'superseded' ELSE g.state END AS state,
            coalesce(g.review_revision,g.submission_revision) AS revision,
            coalesce(g.superseded_at,g.reviewed_at) AS reviewed_at
            FROM identity_private_evidence e JOIN identity_private_evidence_generations g
                USING(application_id,submission_revision)
            WHERE e.id=$1 AND e.subject_id=$2 FOR SHARE OF e,g""", object_id, subject)
    elif source == 'l02_listing_reviews':
        record = await tx.fetchrow("""SELECT proof->>'state' AS state,(proof->>'revision')::bigint AS revision,
            (SELECT max(created_at) FROM l02_listing_review_audit a WHERE a.listing_id=r.listing_id
             AND a.action='decide' AND a.photo_id=r.photo_id
             AND a.revision=(r.proof->>'revision')::bigint) AS reviewed_at
            FROM l02_listing_reviews r WHERE photo_id=$1 AND binding->>'actor_id'=$2
            AND proof->>'evidence_ref'=photo_id::text FOR SHARE""", object_id, str(subject))
    elif source == 'identity_detached_listing_photos':
        record = await tx.fetchrow("""SELECT CASE WHEN closed_at IS NOT NULL THEN 'superseded'
                 WHEN proof->>'state'='correction' AND reviewed_at IS NOT NULL THEN 'superseded'
                 ELSE proof->>'state' END AS state,
            (proof->>'revision')::bigint + (closed_at IS NOT NULL)::int AS revision,
            coalesce(closed_at,reviewed_at) AS reviewed_at
            FROM identity_detached_listing_photos WHERE photo_id=$1 AND binding->>'actor_id'=$2
            AND (proof->>'evidence_ref'=photo_id::text
                 OR (closed_at IS NOT NULL AND proof->>'state'='issued'
                     AND proof->>'evidence_ref' IS NULL)) FOR SHARE""", object_id, str(subject))
    else:
        return await possession_decision(tx, subject, object_id, now)
    if not record or not record['revision']:
        return None
    state = record['state']
    if state in {'assigned', 'pending', 'correction'}:
        return dict(decision='retain', revision=record['revision'],
                    expires_at=(now + timedelta(seconds=60)).isoformat())
    elif state in {'approved', 'rejected', 'superseded', 'suspended'} and record['reviewed_at']:
        return finalized_decision(now, record['reviewed_at'], record['revision'])
    return None


def finalized_decision(now, reviewed_at, revision, *, active_case=False):
    deadline = reviewed_at + timedelta(days=30)
    expires = now + timedelta(seconds=60)
    due = not active_case and now >= deadline
    if not active_case and not due:
        expires = min(expires, deadline)
    return dict(decision='remove' if due else 'retain', revision=revision, expires_at=expires.isoformat())


async def possession_decision(tx, subject, photo_id, now):
    photo = await tx.fetchrow("""SELECT created_at,submitted_at FROM identity_l19_possession_photos
        WHERE id=$1 AND subject_id=$2 FOR SHARE""", photo_id, subject)
    if not photo:
        return None
    review = await tx.fetchrow("""SELECT revision,final_review_at,active_case
        FROM identity_data_possession_reviews WHERE photo_id=$1 FOR SHARE""", photo_id)
    freshness_deadline = now + timedelta(seconds=60)
    expires = freshness_deadline.isoformat()
    if await tx.fetchval('SELECT 1 FROM identity_data_legacy_possession_holds WHERE photo_id=$1', photo_id):
        return dict(decision='retain', revision=review['revision'] if review else 1,
                    expires_at=expires, restore_allowed=bool(review and review['final_review_at']))
    if review and review['final_review_at'] is not None:
        return finalized_decision(now, review['final_review_at'], review['revision'],
                                  active_case=review['active_case'])
    history = await tx.fetchrow('SELECT * FROM identity_data_possession_history WHERE photo_id=$1', photo_id)
    if history['needs_review']:
        final = history['closed_review_at']
        if final is None or not history['matches_content']:
            return None
        return finalized_decision(now, final, history['revision'])
    upload_deadline = photo['created_at'] + timedelta(days=7)
    unsubmitted = photo['submitted_at'] is None and review is None
    due = unsubmitted and now >= upload_deadline
    if unsubmitted and not due:
        expires = min(freshness_deadline, upload_deadline).isoformat()
    return dict(decision='remove' if due else 'retain', revision=review['revision'] if review else 1,
                expires_at=expires, restore_allowed=not due)
