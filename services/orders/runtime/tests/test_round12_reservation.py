import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover
from httpx import Response

from service_app import authority_transport

MODULES = Path(__file__).resolve().parents[2]/'modules'


@pytest.mark.parametrize('status,body,expected',[
    (409,b'{"reason":"maintenance_recovery_designation_pending"}','assessment_waiting_for_business'),
    (409,b'{ "reason" : "maintenance_recovery_designation_pending" }','assessment_waiting_for_business'),
    (409,b'{"reason":"maintenance_recovery_designation_pending","other":true}','assessment_unavailable'),
    (409,b'{"reason":"missing_staff"}','assessment_unavailable'),
    (409,b'{"reason":"maintenance_recovery_designation_pending","reason":"maintenance_recovery_designation_pending"}','assessment_unavailable'),
    (503,b'{"reason":"maintenance_recovery_designation_pending"}','assessment_unavailable'),
    (403,b'{"reason":"maintenance_recovery_designation_pending"}','assessment_unavailable'),
    (409,b'["maintenance_recovery_designation_pending"]','assessment_unavailable'),
    (409,b'','assessment_unavailable'),
    (200,b'{"reason":"maintenance_recovery_designation_pending"}','assessment_unavailable'),
])
def test_reservation_reports_only_exact_business_wait_before_any_write(monkeypatch,status,body,expected):
    module = next(m for m in discover(MODULES) if m.id=='L24.owned-watch')
    reserve = module.load('assessment.py:reserve')
    dependencies = reserve.__globals__
    buyer,watch,brand,org,offer,request_id,operation,fee = [uuid4() for _ in range(8)]
    reservation = dependencies['Reservation'](operation_id=operation,request_id=request_id,request_revision=2,watch_id=watch,
        watch_revision=3,brand_id=brand,organization_id=org,quote_id=offer,quote_revision=1,fee_acceptance_operation_id=fee,
        return_terms={'mode':'deliver','address':'Agreed address','recipient_id':buyer,'accepted_window_hours':168})
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=None),execute=AsyncMock())
    @asynccontextmanager
    async def uow(*args,**kwargs):
        yield tx
    transport = authority_transport.AuthorityTransport()
    transport.paths['service-operations']='/internal/v1/orders-authority'
    http = AsyncMock(return_value=Response(status,content=body))
    monkeypatch.setattr(transport,'client',lambda destination:SimpleNamespace(request=http))
    monkeypatch.setattr(transport,'headers',lambda destination:{})
    monkeypatch.setattr(authority_transport,'transaction_deadline',AsyncMock(return_value=datetime.now(timezone.utc)+timedelta(seconds=2)))
    from service_app.current_sources import SourcePorts
    source = SourcePorts('service-operations',transport,'service-operations')
    app = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None,intake_authority=source)))
    principal = SimpleNamespace(actor=SimpleNamespace(subject_id=buyer,organization_id=None),roles=['buyer'])
    monkeypatch.setitem(dependencies,'unit_of_work',uow)
    monkeypatch.setitem(dependencies,'command_body',AsyncMock(return_value=reservation))
    monkeypatch.setitem(dependencies,'ownership',AsyncMock(return_value=({'buyer_id':buyer,'id':uuid4()},None,{'status':'buyer_owned'})))
    monkeypatch.setitem(dependencies,'require_marketplace_activity',lambda actor:None)
    monkeypatch.setitem(dependencies,'require_admission',AsyncMock())
    monkeypatch.setitem(dependencies,'accepted_offer',AsyncMock(return_value={'offer_id':str(offer)}))
    with pytest.raises(PublicError,match=f'^{expected}$') as refusal:
        asyncio.run(reserve(app,principal,str(operation)))
    assert refusal.value.status==503
    tx.execute.assert_not_awaited()
    assert tx.fetchrow.await_count==1
    http.assert_awaited_once()
