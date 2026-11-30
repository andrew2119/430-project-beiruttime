import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from service_app import current_sources


@pytest.mark.parametrize('kind,transfer,allowed',[('release',1900,True),('release',0,False),('job_fee',None,False),
    ('failed_authentication',None,False),('refund',None,False)])
def test_job_money_cannot_use_the_generic_authority_or_sale_charges(monkeypatch,kind,transfer,allowed):
    order, quote = uuid4(), uuid4()
    movement = SimpleNamespace(order_id=order,quote_id=quote,quote_revision=2,kind=kind,
                               release_amounts=SimpleNamespace(transfer_minor=transfer))
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value={'quote_id':quote,'quote_revision':2,'snapshot':{}}))
    authority = AsyncMock(side_effect=AssertionError('unexpected generic source'))
    runtime = current_sources.compose(SimpleNamespace,object(),SimpleNamespace(read=authority))
    monkeypatch.setattr(current_sources,'lock_order',AsyncMock(return_value={'order_kind':'service_job'}))
    economics, native, approved = object(),object(),object()
    monkeypatch.setattr(current_sources,'retained_money',lambda *_:economics)
    monkeypatch.setattr(current_sources,'cancellation_refund',AsyncMock(return_value=None))
    locked = AsyncMock(return_value=native)
    monkeypatch.setattr(current_sources,'locked_facts',locked)
    release = AsyncMock(return_value=approved)
    monkeypatch.setattr(current_sources,'release_policy',release)
    result = runtime.money_policy_reader(tx,movement,'service-operations')
    if allowed:
        assert asyncio.run(result) is approved
        assert release.await_args.args[3:]==(native,economics)
    else:
        with pytest.raises(ConnectionError,match='job_money_basis_unavailable'):
            asyncio.run(result)
        release.assert_not_awaited()
        locked.assert_not_awaited()
    authority.assert_not_awaited()


@pytest.mark.parametrize('status,body,headers,expected',[
    (409,b'',{'Retry-After':'1'},'retry'),
    (409,b'',{},None),
    (409,b'{"reason":"d24_freeze_binding_conflict"}',{},'d24_freeze_binding_conflict'),
    (409,b'{"reason":"d24_freeze_superseded"}',{},'d24_freeze_superseded'),
    (409,b'{"reason":"d24_freeze_superseded","reason":"d24_freeze_superseded"}',{},None),
    (409,b'{"reason":"d24_freeze_binding_conflict","extra":true}',{'Retry-After':'1'},None),
    (503,b'{"reason":"d24_freeze_binding_conflict"}',{},None),
])
def test_d24_r54_only_recognizes_the_exact_conflict_reasons(status,body,headers,expected):
    from httpx import Response
    from service_app.d24_work_freeze import conflict_reason

    assert conflict_reason(Response(status,content=body,headers=headers))==expected


@pytest.mark.parametrize('state,body,expected',[
    ('aborted',b'{"acknowledged":true,"work_revision":null}',None),
    ('aborted',b'{"acknowledged":true,"work_revision":0}',0),
    ('recorded',b'{"acknowledged":true,"work_revision":0}',0),
    ('recorded',b'{"acknowledged":true,"work_revision":1}',False),
    ('recorded',b'{"acknowledged":true,"work_revision":null}',False),
    ('aborted',b'{"acknowledged":true,"work_revision":false}',False),
    ('aborted',b'{"acknowledged":true,"work_revision":-1}',False),
    ('aborted',b'{"acknowledged":true,"work_revision":0,"work_revision":0}',False),
    ('aborted',b'{"acknowledged":true}',False),
])
def test_d24_r54_records_only_an_exact_acknowledgement(state,body,expected):
    from httpx import Response
    from service_app.d24_work_freeze import acknowledgement

    value = acknowledgement(Response(200,content=body),{'state':state,'work_revision':0})
    assert type(value) is type(expected) and value==expected
