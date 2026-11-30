"""A committed recipient Inbox row is the availability authority."""
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4
import importlib.util
import sys
import pytest
from pydantic import ValidationError
from bt_contracts.comms.bid_notices.receipts import BidNoticeReceipt
from bt_contracts_core.errors import PublicError


def routes():
    name = 'test_bid_notice_receipts'
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name('routes.py'),
                                                submodule_search_locations=[str(Path(__file__).parent)])
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize('kind', ['bid_accepted', 'outbid'])
@pytest.mark.asyncio
async def test_receipt_waits_for_durable_inbox_and_scopes_every_read(monkeypatch, kind):
    subject, auction, event, notice, inbox = [uuid4() for _ in range(5)]
    row = {'id': notice, 'auction_id': auction, 'sequence': 3, 'source_revision': 8}
    received = datetime(2026, 11, 25, tzinfo=timezone.utc)
    tx = MagicMock()
    tx.fetchrow = AsyncMock(side_effect=[row, None, row, {'id': inbox, 'received_at': received}, None])
    tx.transaction.return_value.__aenter__ = AsyncMock()
    pool = MagicMock()
    pool.acquire.return_value.__aenter__ = AsyncMock(return_value=tx)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    module = routes()
    monkeypatch.setattr(module, 'owner', AsyncMock(return_value=subject))
    pending = await module.notice_receipt(event, request, kind)
    assert pending == {'event_id': str(event), 'notice_id': str(notice),
                       'auction_id': str(auction), 'sequence': 3, 'revision': 8,
                       'kind': kind, 'inbox_id': None, 'available_at': None}
    committed = await module.notice_receipt(event, request, kind)
    assert committed == {**pending, 'inbox_id': str(inbox), 'available_at': received.isoformat()}
    calls = tx.fetchrow.await_args_list
    assert calls[0].args[1:] == (event, subject, kind)
    assert calls[1].args[1:] == (subject, str(notice), auction, kind)
    with pytest.raises(PublicError) as error:
        await module.notice_receipt(event, request, kind)
    assert error.value.status == 404
    assert module.owner.await_count == 3


@pytest.mark.parametrize('inbox,received', [(False, False), (True, True), (False, True), (True, False)])
def test_notice_contract_requires_paired_availability(inbox, received):
    receipt = dict(event_id=uuid4(), notice_id=uuid4(), auction_id=uuid4(), sequence=3,
                   revision=8, kind='outbid', inbox_id=uuid4() if inbox else None,
                   available_at=datetime(2026, 11, 25, tzinfo=timezone.utc) if received else None)
    if inbox != received:
        with pytest.raises(ValidationError):
            BidNoticeReceipt.model_validate(receipt)
    else:
        assert BidNoticeReceipt.model_validate(receipt).model_dump() == receipt
