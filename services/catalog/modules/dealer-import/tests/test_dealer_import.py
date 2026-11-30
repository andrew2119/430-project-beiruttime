"""A dealer's pasted list becomes private drafts, on an isolated Catalog database."""
import asyncio
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

MODULE = Path(__file__).resolve().parents[1]
STEP = 'L20.dealer-import/L20_0001_dealer_import.sql'
TABLES = {'catalog_dealer_imports', 'catalog_dealer_import_serials'}
HEADINGS = 'brand,model,reference,year,condition,location,price_usd,serial\n'
LIST = (HEADINGS + 'Sample,Field Automatic,S-100,2019,Good,Beirut,420.00,SN-0001\n'
        'Sample,Dive Quartz,S-200,19,Good,Beirut,180.00,SN-0002\n'
        'Sample,Field Automatic,S-100,2019,Good,Beirut,420.00,sn 0001\n')


@pytest.mark.asyncio
async def test_a_dealers_list_becomes_private_drafts_once(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='catalog'))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    business, staff = uuid4(), uuid4()
    permissions = ['business.stock.write']

    def identity(request):
        if request.url.path == f'/v1/businesses/{business}':
            return httpx.Response(200, json={
                'id': str(business), 'kind': 'dealer', 'state': 'active', 'platform_onboarded': True,
                'authenticated_business': True, 'capabilities': ['sales'], 'public_name': 'Sample Watches'})
        assert request.url.params['organization_id'] == str(business)
        return httpx.Response(200, json={
            'actor': {'subject_id': str(staff), 'session_id': 'proof', 'organization_id': str(business)},
            'roles': ['dealer'], 'permissions': [], 'organizations': [str(business)],
            'organization_grants': [{'organization_id': str(business), 'roles': ['dealer'],
                                     'permissions': permissions}]})

    app.state.catalog_clients = {'identity': DependencyClient(
        'identity', 'http://identity', transport=httpx.MockTransport(identity))}
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')

    async def send(operation, body=LIST):
        return await client.post('/v1/seller/imports', params={'organization_id': str(business)}, content=body,
                                 headers={'Authorization': 'Bearer member', 'Content-Type': 'text/csv',
                                          'Idempotency-Key': operation, 'If-Match': '0'})

    try:
        first = await send('list-one')
        assert first.status_code == 200, first.text
        assert [row['state'] for row in first.json()['items']] == ['draft', 'invalid', 'duplicate']
        listing = first.json()['items'][0]['listing_id']
        saved = await owner.fetchrow('SELECT * FROM catalog_listings WHERE id=$1::uuid', listing)
        assert (saved['status'], saved['seller_type'], saved['seller_label']) == ('draft', 'dealer', 'Sample Watches')
        assert saved['organization_id'] == business

        # Sending the same list again answers the same and adds nothing.
        assert (await send('list-one')).json() == first.json()
        assert (await send('list-one', LIST.replace('420.00', '430.00'))).status_code == 409
        again = await send('list-two')
        assert [row['state'] for row in again.json()['items']] == ['duplicate', 'invalid', 'duplicate']
        assert await owner.fetchval('SELECT count(*) FROM catalog_listings WHERE organization_id=$1', business) == 1
        read = await client.get('/v1/seller/imports/list-one', headers={'Authorization': 'Bearer member'},
                                params={'organization_id': str(business), 'offset': 1})
        assert [row['row'] for row in read.json()['items']] == [2, 3]

        # An imported watch cannot leave draft.
        with pytest.raises(asyncpg.CheckViolationError):
            await owner.execute("UPDATE catalog_listings SET status='published' WHERE id=$1::uuid", listing)

        # Once a draft was imported the way back refuses and removes nothing.
        with pytest.raises(asyncpg.RaiseError, match='Imported drafts exist'):
            await owner.execute((MODULE / 'downgrade/L20_0001_dealer_import.sql').read_text())
        assert await owner.fetchval('SELECT count(*) FROM catalog_dealer_import_serials') == 1
        assert await owner.fetchval('SELECT count(*) FROM migration_ledger WHERE step_id=$1', STEP) == 1

        permissions.clear()
        assert (await send('list-three')).status_code == 403
    finally:
        await client.aclose()
        for value in app.state.catalog_clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()


@pytest.mark.asyncio
async def test_going_back_waits_on_listings_before_it_touches_the_import_tables(database_owner_url):
    publisher = await asyncpg.connect(database_owner_url)
    remover = await asyncpg.connect(database_owner_url)
    removal = None
    try:
        transaction = publisher.transaction()
        await transaction.start()
        await publisher.execute('LOCK TABLE catalog_listings IN ROW EXCLUSIVE MODE')
        removal = asyncio.create_task(
            remover.execute((MODULE / 'downgrade/L20_0001_dealer_import.sql').read_text()))
        for _ in range(100):
            if await publisher.fetchval(
                    "SELECT count(*) FROM pg_locks WHERE NOT granted AND relation='catalog_listings'::regclass"):
                break
            await asyncio.sleep(0.05)
        else:
            pytest.fail('removal never waited for listings')
        # Publishing still reads the serials, so neither side waits on the other.
        await publisher.execute("SET LOCAL lock_timeout='2s'")
        assert await publisher.fetchval('SELECT count(*) FROM catalog_dealer_import_serials') == 0
        await transaction.commit()
        await removal
        assert await publisher.fetchval("SELECT to_regclass('catalog_dealer_import_serials')") is None
    finally:
        if removal and not removal.done():
            removal.cancel()
        await publisher.close()
        await remover.close()


@pytest.mark.asyncio
async def test_the_database_step_reruns_and_goes_back_only_while_nothing_was_imported(database_owner_url):
    async def snapshot(connection):
        tables = {row[0] for row in await connection.fetch(
            "SELECT tablename FROM pg_tables WHERE schemaname='public'")}
        ledger = {row[0] for row in await connection.fetch('SELECT step_id FROM migration_ledger')}
        return tables, ledger

    owner = await asyncpg.connect(database_owner_url)
    try:
        tables, ledger = await snapshot(owner)
        assert TABLES <= tables and STEP in ledger
        await owner.execute((MODULE / 'migrations/L20_0001_dealer_import.sql').read_text())
        assert await snapshot(owner) == (tables, ledger)
        downgrade = (MODULE / 'downgrade/L20_0001_dealer_import.sql').read_text()
        for _ in range(2):
            await owner.execute(downgrade)
            assert await snapshot(owner) == (tables - TABLES, ledger - {STEP})
        await db.migrate(database_owner_url, MODULE.parent)
        assert await snapshot(owner) == (tables, ledger)
    finally:
        await owner.close()
