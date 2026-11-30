"""Persist changes to a winning order's payment uncertainty with the payment write."""

import json
from uuid import UUID, uuid4


async def record(tx, order):
    if order.get('order_kind') != 'sale':
        return
    scope = await tx.fetchrow('''SELECT o.watch_id,o.listing_id,o.buyer_id,o.revision+o.financial_revision AS revision,
        q.snapshot->>'authorization_source_id' AS auction_id,
        (o.state IN ('expired_fenced','payment_unknown') OR EXISTS(SELECT 1 FROM l13_payment_attempts a
          WHERE a.order_id=o.id AND a.state IN ('pending','held')) OR EXISTS (
          SELECT 1 FROM l13_money_reconciliations_active r WHERE r.order_id=o.id)) AS payment_unknown
        FROM l08_orders o JOIN l13_order_quotes q ON q.order_id=o.id AND q.quote_id=o.quote_id
        JOIN l24_auction_support_allocations initial ON initial.order_id=o.id
        WHERE o.id=$1 AND q.snapshot->>'kind'='winner' AND q.snapshot->>'source_verified'='true' ''', order['id'])
    if scope is None:
        return
    try:
        auction = str(UUID(scope['auction_id']))
    except (ValueError, TypeError):
        raise ConnectionError('auction_origin_unavailable') from None
    previous = await tx.fetchrow('''SELECT payment_unknown,financial_revision FROM l24_auction_payment_support
        WHERE order_id=$1 ORDER BY financial_revision DESC LIMIT 1''', order['id'])
    unknown = scope['payment_unknown']
    if (previous is not None and previous['payment_unknown']) == unknown:
        return
    revision = scope['revision']
    if previous and previous['financial_revision'] >= revision:
        revision = await tx.fetchval('''UPDATE l08_orders SET financial_revision=financial_revision+1 WHERE id=$1
            RETURNING revision+financial_revision''', order['id'])
    value = {key: str(scope[key]) for key in ('watch_id','listing_id','buyer_id')} | {'auction_id': auction}
    await tx.execute('''INSERT INTO l24_auction_payment_support(event_id,order_id,financial_revision,payment_unknown,scope)
        VALUES($1,$2,$3,$4,$5::jsonb)''', uuid4(), order['id'], revision, unknown, json.dumps(value))
