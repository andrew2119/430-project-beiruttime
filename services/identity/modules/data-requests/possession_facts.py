"""Current independent review and case decisions for each submitted photo."""
import json
from datetime import datetime, timezone
from hashlib import sha256
from typing import Literal
from uuid import UUID

from fastapi import HTTPException, Request
from pydantic import Field

from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from service_app.identity import live_actor, lock_accounts

from .scheduled_retention import reconcile
from .transport import process_source


class ReviewCommand(Contract):
    operation_id: UUID
    expected_revision: int = Field(strict=True, ge=0)
    action: Literal['assign', 'finalize', 'case']
    reviewer_id: UUID | None = None
    verdict: Literal['approved', 'correction', 'rejected', 'suspended'] | None = None
    active_case: bool | None = Field(default=None, strict=True)
    reason: str = Field(min_length=10, max_length=500)


async def permitted(tx, actor, permission):
    return await tx.fetchval("""SELECT 1 FROM identity_access_grants g
        JOIN identity_accounts a ON a.id=g.subject_id
        WHERE a.id=$1 AND a.status='active' AND g.organization_id IS NULL
        AND g.revoked_at IS NULL AND $2=ANY(g.permissions) LIMIT 1 FOR SHARE OF g""",
        actor, 'identity.private-seller.' + permission)


async def command(photo_id: UUID, body: ReviewCommand, request: Request):
    if (len(body.reason.strip()) < 10 or
            (body.verdict is not None and body.action != 'finalize') or
            (body.action == 'assign') != (body.reviewer_id is not None) or
            (body.action != 'assign') != (body.active_case is not None)):
        raise HTTPException(422)
    async with unit_of_work(request.app.state.pool, lock_key='possession-review:' + str(body.operation_id)) as tx:
        account, _ = await live_actor(tx, request)
        actor = account['id']
        subject = await tx.fetchval('SELECT subject_id FROM identity_l19_possession_photos WHERE id=$1', photo_id)
        await lock_accounts(tx, *(value for value in (actor, subject, body.reviewer_id) if value is not None))
        await live_actor(tx, request, lock=True)
        if not await permitted(tx, actor, 'assign' if body.action == 'assign' else 'review'):
            raise HTTPException(403)
        fingerprint = sha256(body.model_dump_json(exclude={'verdict'} if body.verdict is None else None).encode()).hexdigest()
        previous = await tx.fetchrow("""SELECT * FROM identity_data_possession_review_commands
            WHERE operation_id=$1""", body.operation_id)
        if previous:
            if (previous['actor_id'], previous['photo_id'], previous['payload_digest']) != (actor, photo_id, fingerprint):
                raise HTTPException(409)
            return {'revision': previous['revision']}
        if body.action == 'finalize' and body.verdict is None:
            raise HTTPException(422, 'A possession verdict is required.')
        photo = await tx.fetchrow('SELECT subject_id,submitted_at,listing_id,challenge_id FROM identity_l19_possession_photos WHERE id=$1 FOR UPDATE', photo_id)
        if not photo or actor == photo['subject_id']:
            raise HTTPException(403)
        review = await tx.fetchrow('SELECT * FROM identity_data_possession_reviews WHERE photo_id=$1 FOR UPDATE', photo_id)
        revision = review['revision'] if review else 0
        if body.expected_revision != revision:
            raise HTTPException(409)
        legacy_hold = await tx.fetchrow(
            'SELECT final_review_at FROM identity_data_legacy_possession_holds WHERE photo_id=$1', photo_id)
        history = None
        if not legacy_hold and not (review and review['final_review_at'] is not None):
            history = await tx.fetchrow(
                'SELECT * FROM identity_data_possession_history WHERE photo_id=$1', photo_id)
            if history['closed_review_at'] and history['matches_content']:
                raise HTTPException(409, 'The generation already has a verified final review.')
        if body.action == 'assign':
            if body.reviewer_id in {actor, subject} or not await permitted(tx, body.reviewer_id, 'review'):
                raise HTTPException(403)
            if history and photo['submitted_at'] is None and not history['needs_review']:
                raise HTTPException(409)
            if review and review['final_review_at'] is not None:
                if not review['active_case'] or await permitted(tx, review['reviewer_id'], 'review'):
                    raise HTTPException(409)
            await tx.execute("""INSERT INTO identity_data_possession_reviews
                (photo_id,reviewer_id,revision,assignment_revision)
                VALUES($1,$2,$3,$3) ON CONFLICT(photo_id) DO UPDATE
                SET reviewer_id=excluded.reviewer_id,revision=excluded.revision,
                    assignment_revision=excluded.assignment_revision,verdict_revision=NULL""", photo_id, body.reviewer_id, revision + 1)
            await project_verdict(tx, photo)
        else:
            if not review or review['reviewer_id'] != actor:
                raise HTTPException(403)
            finalize = body.action == 'finalize'
            if finalize and review['final_review_at'] is not None:
                if review['verdict_revision'] is not None or review['active_case'] != body.active_case:
                    raise HTTPException(409)
            if not finalize and review['final_review_at'] is None:
                raise HTTPException(409)
            if legacy_hold and body.action == 'finalize' and not body.active_case:
                raise HTTPException(409, 'Finalize with the existing case open before recording its closure.')
            now = datetime.now(timezone.utc)
            was_active = bool(legacy_hold or (review['final_review_at'] is not None and review['active_case']))
            if legacy_hold and body.action == 'case' and not body.active_case:
                await tx.execute('DELETE FROM identity_data_legacy_possession_holds WHERE photo_id=$1', photo_id)
                await tx.execute('UPDATE identity_l19_possession_photos SET retained_for_case=false WHERE id=$1',
                                 photo_id)
                await tx.execute('UPDATE identity_possession_retention SET active_case=false WHERE photo_id=$1',
                                 photo_id)
            final_review_at = (legacy_hold['final_review_at'] or now) if legacy_hold else now
            await tx.execute("""UPDATE identity_data_possession_reviews
                SET revision=$2,final_review_at=coalesce(final_review_at,$4),active_case=$3,
                    verdict_revision=CASE WHEN $5 THEN $2 ELSE verdict_revision END
                WHERE photo_id=$1""", photo_id, revision + 1, body.active_case, final_review_at, finalize)
            if finalize:
                await project_verdict(tx, photo, {
                    'verdict': body.verdict, 'reviewer_id': str(actor), 'reason': body.reason,
                    'assignment_revision': review['assignment_revision'] or revision,
                    'review_revision': revision + 1,
                })
            if was_active != body.active_case or (legacy_hold and body.action == 'finalize'):
                operations = await tx.fetch("""SELECT body FROM identity_data_requests
                    WHERE scope=$1 AND body::jsonb->>'kind'='delete'
                    AND coalesce(body::jsonb#>>'{domains,identity,state}', '') NOT IN ('deleted','redacted')
                    ORDER BY id FOR UPDATE""", json.dumps([str(subject), str(subject), None]))
                for operation in operations:
                    await process_source(tx, json.loads(operation['body']),
                                         case_closed_at=now if was_active else None)
            await reconcile(tx, 'identity_l19_possession_photos', photo_id, subject, None)
        await tx.execute("""INSERT INTO identity_data_possession_review_commands
            (operation_id,actor_id,photo_id,payload_digest,reason,revision) VALUES($1,$2,$3,$4,$5,$6)""",
            body.operation_id, actor, photo_id, fingerprint, body.reason, revision + 1)
        return {'revision': revision + 1}


async def project_verdict(tx, photo, verdict=None):
    await tx.execute("""UPDATE identity_l19_possession SET seller_review=
        CASE WHEN $4::jsonb IS NULL THEN NULL ELSE $4::jsonb || jsonb_build_object(
            'challenge_id',proof->'challenge_id','proof_revision',proof->'revision',
            'watch_revision',proof->'watch_revision','listing_revision',proof->'listing_revision')
        END
        WHERE listing_id=$1 AND subject_id=$2 AND proof->>'challenge_id'=$3
        AND proof->>'state'='pending'""", photo['listing_id'], photo['subject_id'],
        str(photo['challenge_id']), json.dumps(verdict) if verdict is not None else None)


async def lookup(listing_id: UUID, request: Request):
    async with unit_of_work(request.app.state.pool) as tx:
        account, _ = await live_actor(tx, request, lock=True)
        if not await permitted(tx, account['id'], 'assign'):
            raise HTTPException(403)
        row = await tx.fetchrow("""SELECT f.id,coalesce(r.revision,0) AS revision
            FROM identity_l19_possession_photos f
            JOIN identity_l19_possession p USING(listing_id,subject_id)
            LEFT JOIN identity_data_possession_reviews r ON r.photo_id=f.id
            WHERE f.listing_id=$1 AND p.proof->>'challenge_id'=f.challenge_id::text
            AND p.proof->>'state'='pending'""", listing_id)
        if not row:
            raise HTTPException(404)
        return {'photo_id': str(row['id']), 'revision': row['revision']}


async def generations(listing_id: UUID, request: Request, after: UUID | None = None):
    async with unit_of_work(request.app.state.pool) as tx:
        account, _ = await live_actor(tx, request, lock=True)
        if not await permitted(tx, account['id'], 'assign'):
            raise HTTPException(403)
        rows = await tx.fetch("""SELECT f.id,coalesce(r.revision,0) AS revision,r.final_review_at
            FROM identity_l19_possession_photos f
            LEFT JOIN identity_data_possession_reviews r ON r.photo_id=f.id
            LEFT JOIN identity_data_legacy_possession_holds h ON h.photo_id=f.id
            JOIN identity_data_possession_history old ON old.photo_id=f.id
            WHERE f.listing_id=$1 AND (f.submitted_at IS NOT NULL OR h.photo_id IS NOT NULL OR old.needs_review)
            AND f.subject_id<>$2
            AND ($3::uuid IS NULL OR f.id>$3)
            ORDER BY f.id LIMIT 51""", listing_id, account['id'], after)
        return {'items': [{'photo_id': str(row['id']), 'revision': row['revision'],
                           'finalized': row['final_review_at'] is not None} for row in rows[:50]],
                'next_cursor': str(rows[49]['id']) if len(rows) > 50 else None}


async def evidence(photo_id: UUID, request: Request):
    from starlette.responses import Response

    async with unit_of_work(request.app.state.pool) as tx:
        account, _ = await live_actor(tx, request, lock=True)
        if not await permitted(tx, account['id'], 'review'):
            raise HTTPException(403)
        content = await tx.fetchval("""SELECT f.content FROM identity_l19_possession_photos f
            JOIN identity_data_possession_reviews r ON r.photo_id=f.id
            WHERE f.id=$1 AND r.reviewer_id=$2 AND f.subject_id<>$2
            AND (r.final_review_at IS NULL OR (r.active_case AND r.verdict_revision IS NULL))
            FOR SHARE OF r,f""", photo_id, account['id'])
        if content is None:
            raise HTTPException(403)
        return Response(bytes(content), media_type='image/png', headers={'Cache-Control': 'no-store'})
