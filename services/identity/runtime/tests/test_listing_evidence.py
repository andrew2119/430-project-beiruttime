"""A purged listing photo keeps its review decision and returns a private error."""
import json
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from bt_runtime.app.settings import Settings
from service_app import listing_evidence
from service_app.main import create_app


@pytest.mark.asyncio
async def test_assigned_reviewer_gets_unavailable_after_photo_removal(monkeypatch):
    modules = Path(__file__).resolve().parents[1] / 'modules'
    if not modules.is_dir():
        modules = Path(__file__).resolve().parents[2] / 'modules'
    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=modules))
    module = next(item for item in app.state.modules if item.id == 'L02.private-review')
    review = module.load('listing_review.py:router')
    review_module = __import__(review.routes[0].endpoint.__module__, fromlist=['require_current'])
    subject, reviewer, listing, watch, photo = (uuid4() for _ in range(5))
    binding = {'actor_id': str(subject), 'watch_id': str(watch), 'expected_revision': 1}
    row = {'binding': binding, 'photo': b'test-photo', 'proof': {
        'facts': {'seller_id': str(subject), 'watch_id': str(watch), 'watch_revision': 1,
                  'listing_revision': 1, 'seller_approved': True},
        'revision': 4, 'state': 'approved', 'issued_at': datetime.now(timezone.utc).isoformat(),
        'code_digest': '', 'reviewer_id': str(reviewer), 'evidence_ref': str(photo),
    }}
    reads = []

    class Transaction:
        async def fetchrow(self, sql, listing_id):
            assert listing_id == listing
            return {**row, 'proof': json.dumps(row['proof'])}

        async def execute(self, sql, *values):
            reads.append(values)

    @asynccontextmanager
    async def transaction(pool):
        yield Transaction()

    async def live_actor(tx, request, *, lock):
        return {'id': reviewer}, None

    async def require_current(tx, request, permission, actor):
        assert (permission, actor) == ('identity.private-seller.review', reviewer)

    monkeypatch.setattr(listing_evidence, 'unit_of_work', transaction)
    monkeypatch.setattr(listing_evidence, 'live_actor', live_actor)
    monkeypatch.setattr(review_module, 'require_current', require_current)
    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=modules))
    app.state.pool = None
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        path = f'/v1/listing-reviews/{listing}/photo'
        available = await client.get(path)
        assert available.content == b'test-photo'
        row['photo'] = None
        unavailable = await client.get(path)
        assert unavailable.status_code == 404
        assert unavailable.json()['error']['code'] == 'evidence_unavailable'
        assert unavailable.headers['Cache-Control'] == 'no-store'
    assert len(reads) == 1
    assert row['proof']['state'] == 'approved'
    assert row['proof']['evidence_ref'] == str(photo)
