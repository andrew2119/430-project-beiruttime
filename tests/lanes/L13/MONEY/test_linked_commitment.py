"""Database exclusivity for a linked successor after a separately proved purchase."""
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import asyncpg
import pytest
from bt_contracts.orders.allocation.guarded_v3 import CurrentJobDecision, JobBinding
from bt_runtime.modules import discover


@pytest.mark.asyncio
async def test_second_job_preserves_original_purchase_and_blocks_third_commitment(database_url):
    root = Path(__file__).resolve().parents[4] / 'services/orders/modules'
    allocate = next(module for module in discover(root) if module.id == 'L13.allocation').load('jobs.py:allocate_job')
    buyer, seller, watch, listing, purchase, organization, operator = (uuid4() for _ in range(7))
    job = JobBinding(operation_key='successor', actor_id=buyer, organization_id=organization, order_id=uuid4(),
                     watch_id=watch, expected_revision=1, source_id=uuid4(), source_revision=1,
                     quote_id=uuid4(), quote_revision=1, policy_revision=2, order_kind='customization_job',
                     buyer_id=buyer, request_id=uuid4(), request_revision=1, assessment_id=uuid4(),
                     assessment_revision=1, consent_revision=1, grant_id=uuid4(), grant_revision=1,
                     accepted_terms_revision=1, accepted_line_ids=[uuid4()], total_minor=10000)
    proof = CurrentJobDecision(binding=job, state='authorized', seller_id=seller, seller_type='brand',
                               next_actor=operator, next_review_at=datetime.now(timezone.utc), money={
        'order_kind': 'customization_job', 'currency': 'USD', 'price_minor': 10000, 'buyer_fee_minor': 0,
        'seller_commission_minor': 500, 'seller_net_minor': 9500, 'shipping_minor': 0, 'tax_minor': 0,
        'payable_minor': 10000, 'refundable_max_minor': 10000,
    })
    backend = SimpleNamespace(decision=AsyncMock(return_value=proof), owned_watch_base=AsyncMock(return_value=purchase))
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=1)
    try:
        await pool.execute('''INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode,status,source_id)
            VALUES($1,$2,$3,1,'fixed','reserved',$4)''', watch, listing, seller, purchase)
        await pool.execute('''INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor)
            VALUES($1,$2,$3,$4,$5,$6,'paid_held','USD',515000)''', purchase, watch, listing, buyer, seller, uuid4())
        original = dict(await pool.fetchrow('SELECT * FROM l08_orders WHERE id=$1', purchase))
        accepted = await allocate(pool, job, request_id='linked-order', authority=backend)
        assert accepted['order']['id'] == str(job.order_id)
        previous = dict(await pool.fetchrow('SELECT * FROM l08_orders WHERE id=$1', purchase))
        assert previous.pop('commitment_successor_id') == job.order_id
        original.pop('commitment_successor_id')
        assert previous == original
        assert await pool.fetchval('SELECT source_id FROM l08_watches WHERE id=$1', watch) == job.order_id
        assert await pool.fetchval('SELECT count(*) FROM l08_orders WHERE watch_id=$1', watch) == 2

        competing = job.model_copy(update={'operation_key': 'competing', 'order_id': uuid4(), 'quote_id': uuid4(),
                                          'grant_id': uuid4(), 'expected_revision': 2})
        backend.decision.return_value = proof.model_copy(update={'binding': competing})
        denied = await allocate(pool, competing, request_id='competing-order', authority=backend)
        assert denied['code'] == 'watch_committed'
        assert await pool.fetchval('SELECT count(*) FROM l08_orders WHERE watch_id=$1', watch) == 2
    finally:
        await pool.close()
