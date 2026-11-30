import pytest
from httpx import ASGITransport, AsyncClient
from service_app.caller_address import CallerAddress
from test_accounts import ORIGIN,environment as environment,keys as keys


async def guess(client,email,caller):
    return (await client.post('/v1/accounts/login',headers={'X-BT-Caller-Address':caller},
        json={'email':email,'password':'incorrect'})).status_code


async def sixty_guesses(client,caller):
    # Six emails with ten guesses each stay inside every email's own limit.
    return [await guess(client,f'unknown-{turn//10}@example.test',caller(turn)) for turn in range(60)]


@pytest.mark.asyncio
async def test_two_callers_named_by_the_website_have_separate_budgets(environment):
    _,client=environment
    assert await sixty_guesses(client,lambda _:'203.0.113.7')==[401]*60
    assert await guess(client,'unknown-next@example.test','203.0.113.7')==429
    assert await guess(client,'unknown-next@example.test','203.0.113.8')==401


@pytest.mark.asyncio
async def test_a_caller_address_from_outside_the_private_network_is_ignored(environment):
    app,_=environment
    outside=ASGITransport(app=app,client=('198.51.100.20',40000))
    async with AsyncClient(transport=outside,base_url='http://localhost:3000',headers=ORIGIN) as client:
        # A new name on every guess does not open a new budget.
        assert await sixty_guesses(client,lambda turn:f'203.0.113.{turn}')==[401]*60
        assert await guess(client,'unknown-next@example.test','203.0.113.200')==429


@pytest.mark.asyncio
@pytest.mark.parametrize('peer,named,counted',[
    ('10.128.4.9',['203.0.113.7'],'203.0.113.7'),
    ('fd12:ed84:1a2b::35',['2001:db8:1:2:3:4:5:6'],'2001:db8:1:2::'),
    ('::ffff:10.0.0.5',['::ffff:203.0.113.7'],'203.0.113.7'),
    ('10.128.4.9',['not-an-address'],'10.128.4.9'),
    ('10.128.4.9',['203.0.113.7','203.0.113.8'],'10.128.4.9'),
    ('10.128.4.9',[],'10.128.4.9'),
    ('100.64.0.3',['203.0.113.7'],'100.64.0.3'),
])
async def test_the_address_an_attempt_is_counted_against(peer,named,counted):
    seen={}
    async def app(scope,receive,send):
        seen['client']=scope['client'][0]
    headers=[(b'x-bt-caller-address',value.encode()) for value in named]
    await CallerAddress(app)({'type':'http','client':(peer,40000),'headers':headers},None,None)
    assert seen['client']==counted
