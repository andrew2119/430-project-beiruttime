"""Mounts the reviewer checks on the trust service."""
from uuid import UUID
from datetime import datetime, timezone
from fastapi import Depends, Request
from bt_contracts.trust.fraud_signals.v1 import Bid, Photo, Scan
from .adapter import create_router, lease
from .provider import CaseProvider
from .store import PostgresStore

# Identity, Catalog and Auction are read inside one lease.
LEASE_SECONDS = 3


def compose(request: Request):
    state = request.app.state
    if getattr(state, 'fraud_signal_provider', None) is None:
        state.fraud_signal_provider = CaseProvider()
        state.fraud_signal_store = PostgresStore()


router = create_router(Scan, Photo, Bid, lease_seconds=LEASE_SECONDS, dependencies=[Depends(compose)])


@router.get('/cases/{case_id}')
async def case_checks(case_id: UUID, request: Request, page: int = 1, page_size: int = 20):
    """Past checks for a held case, and the exact record a new check must name."""
    async with lease(request, None, LEASE_SECONDS) as (store, snapshot):
        context = snapshot['context']
        records = await store.page(context, datetime.now(timezone.utc), page, page_size)
        binding = {key: context[key] for key in
                   ('organization_id', 'subject_id', 'watch_id', 'source_revision', 'record_revision')}
        return {**records, 'binding': binding}
