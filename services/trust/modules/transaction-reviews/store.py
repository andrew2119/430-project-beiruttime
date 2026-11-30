"""Saved reviews on Trust's database, under the rules the reference model states."""
import json
from uuid import uuid4

from bt_runtime.app.db import unit_of_work

from .model import Refused, check_buyer, check_create, check_current, check_source, confirmed

PAGE = 20
# Either name of a seller finds the reviews of the sales made under it.
SOLD_BY = '(seller_id=$1 OR organization_id=$1) AND visible'


async def create(pool, command, access, source):
    """Save one new review, or repeat the answer already given to this operation.

    The caller has checked the command's shape and read both the actor and the purchase afresh."""
    check_buyer(command, source)
    payload = json.dumps(command, sort_keys=True, ensure_ascii=False)
    operation, purchase = command['operation_id'], command['subject_id']
    # Always the operation first, then the purchase, so two writers cannot wait on each other.
    async with unit_of_work(pool, lock_key='transaction-review-operation:' + operation) as db:
        await db.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                         'transaction-review-purchase:' + purchase)
        prior = await db.fetchrow('SELECT actor_id,payload,result FROM l18_transaction_review_receipts '
                                  'WHERE operation_id=$1', operation)
        if prior:
            if prior['actor_id'] != command['actor_id'] or prior['payload'] != payload:
                raise Refused('operation_conflict')
            return json.loads(prior['result'])
        check_source(command, source)
        revision = await db.fetchval('SELECT revision FROM l18_transaction_reviews WHERE purchase_id=$1', purchase)
        check_current(command, source, revision or 0)
        rating, text = check_create(command, source, access, revision is not None, None)
        await db.execute('INSERT INTO l18_transaction_reviews (purchase_id,review_ref,seller_id,organization_id,'
                         'buyer_id,watch_id,rating,text,revision) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1)',
                         purchase, uuid4().hex, source['seller_id'], source['organization_id'],
                         command['actor_id'], command['watch_id'], rating, text)
        result = confirmed(command, 1)
        await db.execute('INSERT INTO l18_transaction_review_receipts (operation_id,actor_id,payload,result) '
                         'VALUES ($1,$2,$3,$4)', operation, command['actor_id'], payload, json.dumps(result))
        await db.execute('INSERT INTO l18_transaction_review_outbox (operation_id,payload) VALUES ($1,$2)',
                         operation, json.dumps({'schema_version': 'transaction-reviews.v1',
                                                'subject_id': purchase, 'revision': 1}))
    return result


async def own(pool, purchases, buyer):
    """The buyer's own saved reviews among these purchases. Nobody else learns whether one exists."""
    async with pool.acquire(timeout=2) as db:
        rows = await db.fetch('SELECT purchase_id,rating,text FROM l18_transaction_reviews '
                              'WHERE purchase_id=ANY($1::text[]) AND buyer_id=$2', purchases, buyer)
    return [dict(row) for row in rows]


async def public(pool, seller, page=1):
    """One page of a seller's visible reviews, newest first, with the totals of all of them."""
    async with pool.acquire(timeout=2) as db:
        # One snapshot, so the totals and the page describe the same reviews.
        async with db.transaction(isolation='repeatable_read', readonly=True):
            counted = {row['rating']: row['number'] for row in await db.fetch(
                f'SELECT rating,count(*) AS number FROM l18_transaction_reviews WHERE {SOLD_BY} GROUP BY rating', seller)}
            rows = await db.fetch(
                f'SELECT review_ref,rating,text,NULL::text AS reply FROM l18_transaction_reviews WHERE {SOLD_BY} '
                'ORDER BY created_at DESC,purchase_id LIMIT $2 OFFSET $3', seller, PAGE, (page - 1) * PAGE)
    counts = [counted.get(rating, 0) for rating in range(1, 6)]
    total = sum(counts)
    return {'items': [dict(row) for row in rows], 'total': total, 'distribution': counts,
            'average': sum((index + 1) * number for index, number in enumerate(counts)) / total if total else None,
            'page': page, 'next_page': page + 1 if page * PAGE < total else None}
