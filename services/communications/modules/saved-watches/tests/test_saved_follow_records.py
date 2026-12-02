"""Saved watches, saved searches and followed sellers against a real database and a stand-in public catalog."""
import asyncio
import importlib
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import ModuleType, SimpleNamespace
from uuid import uuid4

import pytest
from bt_contracts.comms.saved_searches.models import Command as SearchCommand
from bt_contracts.comms.saved_searches.models import Criteria
from bt_contracts.comms.seller_follows.schema import Command as FollowCommand
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from bt_runtime.supervisor import LoopSupervisor
from service_app import database
from service_app.discovery import runtime_discover
from service_app.listing_facts import ABSENT

pytest_plugins = ['bt_runtime.testing']
MODULES = Path(__file__).resolve().parents[2]


def module(folder, name):
    package = 'under_test_' + folder.replace('-', '_')
    if package not in sys.modules:
        held = sys.modules[package] = ModuleType(package)
        held.__path__ = [str(MODULES / folder)]
    return importlib.import_module(f'{package}.{name}')


class Facts:
    """What the owning services would answer."""

    def __init__(self):
        self.watches, self.records, self.sellers, self.sold = {}, {}, {}, set()

    def publish(self, seller, published, price='500.00', revision=1):
        listing = str(uuid4())
        self.watches[listing] = {
            'id': listing, 'revision': revision, 'title': 'Field watch', 'price': {'amount': price, 'currency': 'USD'},
            'sale_mode': 'fixed', 'sale_state': 'available', 'published_at': published.isoformat(), 'demo': False,
            'seller': {'id': str(seller), 'display_name': 'Cedar Time', 'kind': 'dealer'}}
        self.records[listing] = {'physical_watch_id': str(uuid4()), 'revision': revision, 'is_demo': False}
        return listing

    async def watch(self, listing_id):
        return self.watches.get(listing_id, ABSENT)

    async def sale(self, listing_id):
        return {'listing_id': listing_id, 'sold': listing_id in self.sold}

    async def auction(self, listing_id):
        return None

    async def listing(self, listing_id):
        return self.records.get(listing_id, ABSENT)

    async def publication(self, listing_id):
        return {} if listing_id in self.watches else ABSENT

    async def profile(self, subject_id):
        return self.sellers.get(subject_id, ABSENT)

    async def search(self, **filters):
        return [item for item in self.watches.values()
                if filters.get('seller_id') in (None, '', item['seller']['id'])]


@pytest.fixture
async def pool(database_url, database_owner_url):
    await database.migrate(database_owner_url)
    held = await database.create_pool(database_url, 4)
    yield held
    await held.close()


def save(revision, alerts=('price', 'sold'), saved=True, operation=None):
    return {'schema_version': 'communications.saved-watches.v1', 'operation_id': operation or str(uuid4()),
            'expected_revision': revision, 'saved': saved, 'alerts': list(alerts)}


@pytest.mark.asyncio
async def test_a_saved_watch_raises_each_chosen_change_once_and_marks_a_sale(pool):
    facts, owner = Facts(), uuid4()
    listing = facts.publish(uuid4(), datetime.now(UTC))
    store = module('saved-watches', 'records').SavedWatches(pool, facts)
    first = save(0)
    assert (await store.save(owner, listing, first))['revision'] == 1
    assert (await store.save(owner, listing, first))['revision'] == 1
    with pytest.raises(PublicError) as changed:
        await store.save(owner, listing, {**first, 'alerts': []})
    assert changed.value.code == 'conflict'
    assert await store.check_due() == 0

    facts.watches[listing].update(price={'amount': '450.00', 'currency': 'USD'}, revision=2)
    assert await store.check_due() == 1
    assert await store.check_due() == 0
    alerts = await store.alerts(owner, 0, 20)
    assert (alerts['total'], alerts['unread']) == (1, 1)
    assert alerts['items'][0]['detail'] == {'from_minor': 50000, 'to_minor': 45000}

    facts.sold.add(listing)
    assert await store.check_due() == 1
    card = (await store.listing(owner, 0, 20))['items'][0]
    assert (card['status'], card['price_minor'], card['title']) == ('sold', 45000, 'Field watch')
    assert (await store.listing(uuid4(), 0, 20))['total'] == 0

    await store.save(owner, listing, save(1, saved=False, alerts=()))
    facts.watches[listing]['price'] = {'amount': '400.00', 'currency': 'USD'}
    assert await store.check_due() == 0
    assert (await store.listing(owner, 0, 20))['total'] == 0


def follow(actor, seller, revision, following=True):
    return FollowCommand(schema_version='seller-follows.v1', operation_id=uuid4(), actor_id=actor, seller_id=seller,
                         expected_revision=revision, following=following, alerts_enabled=following)


@pytest.mark.asyncio
async def test_a_followed_seller_raises_one_notice_for_each_later_publication(pool):
    facts, actor, seller = Facts(), uuid4(), uuid4()
    store = module('seller-follows', 'records').SellerFollows(pool, facts)
    with pytest.raises(PublicError) as unknown:
        await store.command(actor, follow(actor, seller, 0))
    assert unknown.value.code == 'unavailable'
    facts.sellers[str(seller)] = {'state': 'ready', 'identity': {'name': 'Cedar Time', 'kind': 'dealer'}}
    facts.publish(seller, datetime.now(UTC) - timedelta(days=1))
    command = follow(actor, seller, 0)
    receipt = await store.command(actor, command)
    assert await store.command(actor, command) == receipt
    assert await store.check_due() == 0

    facts.publish(seller, datetime.now(UTC) + timedelta(seconds=5))
    assert await store.check_due() == 1
    assert await store.check_due() == 0
    page = await store.page(actor, 0)
    assert [(item['name'], item['following']) for item in page['items']] == [('Cedar Time', True)]
    notices = await store.notices(actor, 0)
    assert (notices['total'], notices['unread'], notices['items'][0]['title']) == (1, 1, 'Field watch')
    assert (await store.notices(uuid4(), 0))['total'] == 0

    with pytest.raises(PublicError) as stale:
        await store.command(actor, follow(actor, seller, 0, following=False))
    assert stale.value.code == 'stale_revision'
    await store.command(actor, follow(actor, seller, 1, following=False))
    facts.publish(seller, datetime.now(UTC) + timedelta(seconds=10))
    assert await store.check_due() == 0
    assert (await store.page(actor, 0))['total'] == 0


@pytest.mark.asyncio
async def test_a_price_edit_does_not_repeat_the_publication_notice(pool):
    facts, actor, seller = Facts(), uuid4(), uuid4()
    store = module('seller-follows', 'records').SellerFollows(pool, facts)
    facts.sellers[str(seller)] = {'state': 'ready', 'identity': {'name': 'Cedar Time', 'kind': 'dealer'}}
    await store.command(actor, follow(actor, seller, 0))
    listing = facts.publish(seller, datetime.now(UTC) + timedelta(seconds=5))
    assert await store.check_due() == 1
    facts.watches[listing].update(price={'amount': '450.00', 'currency': 'USD'}, revision=2)
    assert await store.check_due() == 0
    assert (await store.notices(actor, 0))['total'] == 1


@pytest.mark.asyncio
async def test_a_withdrawn_seller_name_is_no_longer_shown(pool):
    facts, actor, seller = Facts(), uuid4(), uuid4()
    store = module('seller-follows', 'records').SellerFollows(pool, facts)
    facts.sellers[str(seller)] = {'state': 'ready', 'identity': {'name': 'Cedar Time', 'kind': 'private'}}
    await store.command(actor, follow(actor, seller, 0))
    facts.publish(seller, datetime.now(UTC) + timedelta(seconds=5))
    assert await store.check_due() == 1
    facts.sellers.clear()
    # A watch still on sale names the seller, so the name stays public.
    assert (await store.status(actor, seller))['name'] == 'Cedar Time'
    facts.watches.clear()
    assert (await store.status(actor, seller))['name'] is None
    assert [item['name'] for item in (await store.page(actor, 0))['items']] == [None]
    assert [item['seller_name'] for item in (await store.notices(actor, 0))['items']] == [None]


@pytest.mark.asyncio
async def test_a_choice_saved_during_a_pass_is_not_overwritten_by_the_older_read(pool):
    facts, owner = Facts(), uuid4()
    listing = facts.publish(uuid4(), datetime.now(UTC))
    store = module('saved-watches', 'records').SavedWatches(pool, facts)
    await store.save(owner, listing, save(0, alerts=('sold',)))
    read = facts.watch

    async def raced(listing_id):
        older = dict(await read(listing_id))
        facts.watch = read
        facts.watches[listing_id] = {**older, 'price': {'amount': '450.00', 'currency': 'USD'}, 'revision': 2}
        await store.save(owner, listing_id, save(1))
        return older

    facts.watch = raced
    assert await store.check_due() == 0
    assert await store.check_due() == 0


@pytest.mark.asyncio
async def test_an_empty_saved_search_notices_a_new_publication_once(pool):
    facts, owner = Facts(), uuid4()
    matching = module('saved-searches', 'matching')
    service = module('saved-searches', 'service')
    provider = matching.CatalogProvider(facts)
    command = SearchCommand(operation_id=uuid4(), subject_id=uuid4(), expected_revision=0, name='Every watch',
                            criteria=Criteria(), alerts_enabled=True)
    facts.publish(uuid4(), datetime.now(UTC) - timedelta(days=1))
    async with unit_of_work(pool, lock_key='saved-searches:' + str(owner)) as tx:
        await service.command(tx, owner, command, provider)
    walk = matching.Matching(pool, provider)
    assert await walk.check_due() == 0

    since = await pool.fetchval('SELECT eligible_at FROM l22_saved_searches WHERE owner_id=$1', owner)
    await asyncio.sleep(.05)
    listing = facts.publish(uuid4(), since + timedelta(milliseconds=10))
    provider.kept.clear()
    assert await walk.check_due() == 1
    assert await walk.check_due() == 0
    rows = await pool.fetch('SELECT listing_id,subscription_id FROM l22_match_notices WHERE owner_id=$1', owner)
    assert [(str(row['listing_id']), row['subscription_id']) for row in rows] == [(listing, command.subject_id)]


@pytest.mark.asyncio
async def test_a_private_maximum_raise_is_not_a_new_bid(pool):
    facts, owner = Facts(), uuid4()
    listing = facts.publish(uuid4(), datetime.now(UTC))
    facts.watches[listing]['sale_mode'] = 'auction'
    snapshot = {'last_sequence': 1, 'bids': [{'sequence': 1, 'amount': {'amount': '500.00', 'currency': 'USD'}}]}

    async def auction(listing_id):
        return snapshot

    facts.auction = auction
    store = module('saved-watches', 'records').SavedWatches(pool, facts)
    await store.save(owner, listing, save(0, ('bid',)))
    snapshot['last_sequence'] = 2
    assert await store.check_due() == 0
    snapshot['last_sequence'] = 3
    snapshot['bids'].append({'sequence': 3, 'amount': {'amount': '525.00', 'currency': 'USD'}})
    assert await store.check_due() == 1
    assert (await store.alerts(owner, 0, 10))['items'][0]['detail'] == {'to_minor': 52500}


@pytest.mark.asyncio
async def test_a_confirmed_sale_stays_shown_while_it_cannot_be_read(pool):
    facts, owner = Facts(), uuid4()
    listing = facts.publish(uuid4(), datetime.now(UTC))
    store = module('saved-watches', 'records').SavedWatches(pool, facts)
    await store.save(owner, listing, save(0, ()))
    facts.sold.add(listing)
    assert (await store.listing(owner, 0, 20))['items'][0]['status'] == 'sold'

    async def unanswered(listing_id):
        return None

    facts.sale = unanswered
    del facts.watches[listing]
    kept = (await store.listing(owner, 0, 20))['items'][0]
    assert (kept['status'], kept['current'], kept['title'], kept['seller']) == ('sold', False, 'Field watch', None)


async def test_the_service_starts_and_one_worker_runs_all_three_saved_list_passes(monkeypatch):
    """Nine registered workers once stopped the whole service at startup: it supervises at most eight."""
    found = {each.id: each for each in runtime_discover(MODULES)}
    LoopSupervisor(None, {f'{each.id}:{reference}': None for each in found.values() for reference in each.workers})
    hooks = {name: each.load(reference) for each in found.values() for name, reference in each.hooks.items()}
    watches = found['L22.saved-watches']
    worker = watches.load(watches.workers[0])
    ran = []

    async def once(stop, seconds, work, log):
        ran.append((log.name, seconds))

    monkeypatch.setattr(sys.modules[worker.__module__], 'every', once)
    await worker(SimpleNamespace(state=SimpleNamespace(pool=None, hooks=hooks)), asyncio.Event())
    # Device alerts ride along; with no sending key here that pass stays off.
    assert sorted(ran) == [('communications.browser-push', 3600), ('communications.saved-searches', 30),
                           ('communications.saved-watches', 20), ('communications.seller-follows', 20)]
