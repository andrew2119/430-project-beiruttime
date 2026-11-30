"""Deliver durable Orders uncertainty transitions with the original Auction clock."""

import asyncio
import json
from datetime import timedelta, timezone
from uuid import UUID

from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from pydantic import AwareDatetime, Field, StrictInt

from service_app.authority_transport import AuthorityTransport
from service_app.orders_kernel import decoded


class AuctionBinding(Contract):
    auction_id: UUID
    listing_id: UUID
    watch_id: UUID
    buyer_id: UUID
    order_id: UUID
    result_revision: StrictInt = Field(ge=1)
    held_since: AwareDatetime


async def deliver_one(pool, transport):
    async with unit_of_work(pool) as tx:
        row = await tx.fetchrow('''SELECT * FROM l24_auction_payment_support e
            WHERE e.delivered_at IS NULL AND e.retry_at<=clock_timestamp()
              AND NOT EXISTS(SELECT 1 FROM l24_auction_payment_support prior WHERE prior.order_id=e.order_id
               AND prior.financial_revision<e.financial_revision AND prior.delivered_at IS NULL)
            ORDER BY e.retry_at,e.order_id LIMIT 1 FOR UPDATE OF e SKIP LOCKED''')
        if not row:
            return
        try:
            payload = decoded(row['delivery'])
            if payload is None:
                scope = decoded(row['scope']) | {'order_id': str(row['order_id'])}
                source = AuctionBinding.model_validate(await transport.request_json('auction', 'GET',
                    f'/internal/v2/auctions/{scope["auction_id"]}/support-delivery-binding',
                    params={'order_id': scope['order_id']}))
                if source.model_dump(mode='json', include=set(scope)) != scope or source.held_since.utcoffset() != timedelta(0):
                    raise ConnectionError('auction_support_binding_changed')
                payload = {'event_id': str(row['event_id']), 'facts': source.model_dump(mode='json') | {
                    'schema_version': 1, 'financial_revision': row['financial_revision'],
                    'held_since': source.held_since.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'),
                    'reason': 'payment_unknown' if row['payment_unknown'] else None,
                }}
                await tx.execute('UPDATE l24_auction_payment_support SET delivery=$2::jsonb WHERE event_id=$1',
                                 row['event_id'], json.dumps(payload))
                return
            response = await transport.request_json('communications', 'POST', '/internal/v1/support/auction-results/events', binding=payload)
            if not isinstance(response,dict) or set(response) != {'accepted'} or response['accepted'] is not True:
                raise ConnectionError('auction_support_receipt_unconfirmed')
            await tx.execute('UPDATE l24_auction_payment_support SET delivered_at=clock_timestamp() WHERE event_id=$1', row['event_id'])
        except (ConnectionError, PermissionError, TimeoutError, ValueError, TypeError, KeyError):
            await tx.execute("UPDATE l24_auction_payment_support SET retry_at=clock_timestamp()+interval '10 seconds' WHERE event_id=$1",
                             row['event_id'])


async def relay(app, stop):
    transport = AuthorityTransport()
    try:
        while not stop.is_set():
            await deliver_one(app.state.pool, transport)
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass
    finally:
        await transport.close()
