import asyncio
import threading
import pytest
from bt_contracts_core.errors import PublicError
from test_accounts import register,environment as environment,keys as keys


@pytest.mark.asyncio
async def test_legacy_hash_profile_is_read_only_and_upgraded_on_login(environment):
    app,client=environment
    await register(client)
    legacy='scrypt$AAAAAAAAAAAAAAAAAAAAAA==$+RF4mCDRd3vqijnTN1XYGJ7Ugd+50DsEb4BfXrVOdQ0='
    async with app.state.pool.acquire() as tx:
        await tx.execute('UPDATE identity_accounts SET password_hash=$1',legacy)
    response=await client.post('/v1/accounts/login',json={'email':'sample@example.test','password':'not-a-valid-password'})
    assert response.status_code==200
    async with app.state.pool.acquire() as tx:
        assert (await tx.fetchval('SELECT password_hash FROM identity_accounts')).startswith('scrypt$16384$8$5$')


@pytest.mark.asyncio
async def test_cancelled_password_work_retains_capacity_until_thread_finishes(environment):
    app,_=environment
    module=next(module for module in app.state.modules if module.id=='L01.accounts')
    work=module.load('security.py:password_work')
    slots=module.load('security.py:hash_slots')
    started,finish=threading.Event(),threading.Event()
    def blocking_hash():
        started.set();finish.wait(2);return 'synthetic-hash-result'
    task=asyncio.create_task(work(blocking_hash))
    try:
        assert await asyncio.to_thread(started.wait,1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert slots._value==1
        await slots.acquire()
        try:
            with pytest.raises(PublicError):
                await work(lambda:'must-not-run')
        finally:
            slots.release()
    finally:
        finish.set()
    async def released():
        while slots._value!=2:
            await asyncio.sleep(.01)
    await asyncio.wait_for(released(),2)


async def sign_in(client,password='A-long-sample-passphrase!',email='sample@example.test'):
    return (await client.post('/v1/accounts/login',json={'email':email,'password':password})).status_code


@pytest.mark.asyncio
async def test_successful_sign_ins_never_use_up_the_sign_in_limit(environment):
    app,client=environment
    await register(client)
    # More than either limit allows: twelve for one email and sixty for one address.
    assert [await sign_in(client) for _ in range(61)]==[200]*61
    async with app.state.pool.acquire() as tx:
        counts=await tx.fetch('SELECT attempts FROM identity_auth_limits')
    # Only the registration is still counted.
    assert sorted(row['attempts'] for row in counts)==[0,0,1]


@pytest.mark.asyncio
async def test_twelve_wrong_passwords_still_close_an_email_between_successful_sign_ins(environment):
    _,client=environment
    await register(client)
    for _attempt in range(11):
        assert await sign_in(client,'incorrect')==401
        assert await sign_in(client)==200
    assert await sign_in(client,'incorrect')==401
    assert await sign_in(client,'incorrect')==429
    assert await sign_in(client)==429


@pytest.mark.asyncio
async def test_sixty_wrong_passwords_still_close_an_address(environment):
    _,client=environment
    await register(client)
    answers=[await sign_in(client,'incorrect',f'unknown-{turn//10}@example.test') for turn in range(59)]
    assert answers==[401]*59
    assert await sign_in(client)==200
    assert await sign_in(client,'incorrect','unknown-last@example.test')==401
    assert await sign_in(client,'incorrect','unknown-after@example.test')==429
    assert await sign_in(client)==429


@pytest.mark.asyncio
async def test_a_sign_in_is_only_given_back_to_the_window_that_counted_it(environment):
    app,_=environment
    module=next(module for module in app.state.modules if module.id=='L01.accounts')
    limit,give_back=module.load('security.py:limit'),module.load('security.py:give_back')
    async with app.state.pool.acquire() as tx:
        earlier=await limit(tx,'sample-scope')
        await tx.execute("UPDATE identity_auth_limits SET resets_at=now()-interval '1 second'")
        current=await limit(tx,'sample-scope')
        await give_back(tx,'sample-scope',earlier)
        assert await tx.fetchval('SELECT attempts FROM identity_auth_limits')==1
        await give_back(tx,'sample-scope',current)
        assert await tx.fetchval('SELECT attempts FROM identity_auth_limits')==0
