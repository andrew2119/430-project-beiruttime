"""Run source writes with local storage and authority substitutes."""

import importlib
import importlib.util
import json
from contextlib import asynccontextmanager
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import service_app
from bt_contracts.auction.core.models import CreateAuction
from bt_contracts.eligibility.private_review.models import Actor, Binding, Command, Source
from bt_contracts.orders.allocation import CustodyFact, FenceWatch, RegisterWatch, ReserveWatch, Transition


def load_file(path):
    spec = importlib.util.spec_from_file_location('eligibility_private_review_' + path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class SourceStorage:
    """Capture the actual outbox write while supplying the source's current rows."""

    def __init__(self, now):
        self.now = now
        self.events = []
        self.row = AsyncMock(return_value=None)
        self.rows = AsyncMock(return_value=[])

    @asynccontextmanager
    async def acquire(self, **_kwargs):
        yield self

    @asynccontextmanager
    async def transaction(self, **_kwargs):
        yield self

    async def execute(self, statement, *args):
        if 'INSERT INTO outbox' in statement:
            self.events.append((args[1], json.loads(args[2])))

    async def fetchrow(self, statement, *args):
        return await self.row(statement, *args)

    async def fetch(self, statement, *args):
        return await self.rows(statement, *args)

    async def fetchval(self, statement, *_args):
        if statement == 'SELECT clock_timestamp()':
            return self.now
        return None


class Producers:
    def __init__(self, root, load_module, monkeypatch, now):
        self.root = root
        self.load_module = load_module
        self.monkeypatch = monkeypatch
        self.tx = SourceStorage(now)
        self.request = SimpleNamespace(
            app=SimpleNamespace(state=SimpleNamespace(pool=self.tx)),
            state=SimpleNamespace(request_id='test-listing-invalidation'),
            headers={'idempotency-key': 'test-source-operation', 'if-match': '1'},
        )

    def runtime(self, service, name):
        directory = self.root / 'services' / service / 'runtime' / 'service_app'
        self.monkeypatch.setattr(service_app, '__path__', [str(directory), *service_app.__path__])
        return importlib.import_module('service_app.' + name)

    def principal(self, permission):
        return SimpleNamespace(
            actor=SimpleNamespace(subject_id=uuid4(), organization_id=None), permissions={permission},
        )

    def stub(self, function, **values):
        for name, value in values.items():
            self.monkeypatch.setitem(function.__globals__, name, AsyncMock(return_value=value))

    def event(self, event_type):
        event, = [event for destination, event in self.tx.events if destination == 'catalog']
        assert event['type'] == event_type
        return event

    async def auction(self, event_type):
        engine_type = self.runtime('auction', 'engine').AuctionEngine
        principal = self.principal('identity.listings.publish')
        auction, listing, watch = uuid4(), uuid4(), uuid4()
        now = self.tx.now
        command = CreateAuction(
            listing_id=listing, currency='USD', opening_minor=100,
            increment_bands=[{'from_minor': 0, 'step_minor': 10}],
            starts_at=now + timedelta(minutes=1), ends_at=now + timedelta(minutes=10),
        )
        facts = dict(id=auction, currency='USD', listing_id=listing, listing_revision=3,
                     seller_id=principal.actor.subject_id, seller_organization_id=None, opening_minor=100,
                     current_minor=0, increment_bands=[{'from_minor': 0, 'step_minor': 10}],
                     starts_at=command.starts_at, ends_at=command.ends_at, revision=1, mode='bidding',
                     accepted_sequence=0, rules_version='ordinary.v1', extension_policy='none.v1',
                     high_value_minor=10000, reserve_minor=None, leader_id=None)
        dependencies = SimpleNamespace(
            principal=AsyncMock(return_value=principal), fence=AsyncMock(return_value=uuid4()),
            check_fence=AsyncMock(),
            listing=AsyncMock(return_value=dict(id=str(listing), watch_id=str(watch), revision=3,
                                                status='published', seller_id=str(principal.actor.subject_id))),
        )
        engine = engine_type(dependencies)
        def row(statement, *args):
            if 'INSERT INTO auction_lots' in statement:
                return facts | {'id': args[0]}
            if 'UPDATE auction_lots' in statement:
                return facts | {'revision': 2}
            if 'FROM auction_lots' in statement and event_type == 'auction.rules-updated.v1':
                return facts
            return None
        self.tx.row.side_effect = row
        if event_type == 'auction.opened.v1':
            await engine.create(self.request, command)
        else:
            await engine.update_rules(self.request, auction, command)

    async def orders(self, event_type):
        self.runtime('orders', 'orders_kernel')
        module = self.load_module('orders', 'L08.allocation')
        if event_type != 'orders.commitment-expired.v3':
            await self.allocation(module, event_type)
            return

        order, watch, listing = uuid4(), uuid4(), uuid4()
        self.tx.rows.side_effect = [
            [dict(id=order, watch_id=watch, listing_id=listing, revision=2, currency='USD',
                  state='awaiting_payment', deadline=self.tx.now)],
            [],
        ]
        self.tx.row.return_value = {'source_id': order, 'status': 'reserved', 'revision': 1}
        await module.load('workers.py:expire')(self.tx)

    async def allocation(self, module, event_type):
        watch, listing, seller, order, quote = (uuid4() for _ in range(5))
        actor = self.principal('orders.manage')
        actor.permissions.add('orders.intake')
        actor.roles = {'buyer'}
        actor.organizations = set()
        watch_row = dict(id=watch, listing_id=listing, seller_id=seller, organization_id=None,
                         listing_revision=3, sale_mode='fixed', is_demo=False, status='available', revision=1)
        order_row = dict(id=order, watch_id=watch, listing_id=listing, buyer_id=actor.actor.subject_id,
                         seller_id=seller, organization_id=None, quote_id=quote, state='awaiting_payment',
                         currency='USD', total_minor=100, revision=1, deadline=None, is_demo=False)

        async def command(_pool, _actor, _key, _kind, _body, apply, **_kwargs):
            return await apply(self.tx)

        register = module.load('routes.py:register')
        self.monkeypatch.setitem(register.__globals__, 'service', Mock())
        self.monkeypatch.setitem(register.__globals__, 'command', command)
        if event_type == 'orders.watch-registered.v1':
            self.tx.row.side_effect = [None, watch_row]
            body = RegisterWatch(watch_id=watch, listing_id=listing, seller_id=seller,
                                 listing_revision=3, sale_mode='fixed')
            result = await register(body, self.request, 'test-register')
        elif event_type == 'orders.fenced.v1':
            watch_row.update(sale_mode='auction', source_id=None)
            self.tx.row.side_effect = [watch_row, watch_row | {'status': 'fenced', 'revision': 2}]
            body = FenceWatch(source_id=uuid4(), expected_revision=1, reason='Test fencing')
            result = await module.load('routes.py:fence')(watch, body, self.request, 'test-fence')
        elif event_type == 'orders.reserved.v1':
            reserve = module.load('routes.py:reserve')
            price = SimpleNamespace(quote_id=quote, buyer_id=actor.actor.subject_id, listing_id=listing,
                                    listing_revision=3, currency='USD', total_minor=100,
                                    expires_at=self.tx.now + timedelta(minutes=5))
            self.stub(reserve, quote=price, reservation_notice=None, payment_notice=None)
            self.tx.row.side_effect = [
                watch_row, order_row | {'state': 'awaiting_notification'},
            ]
            body = ReserveWatch(watch_id=watch, quote_id=quote, expected_revision=1)
            result = await reserve(body, self.request, actor, 'test-reserve')
        elif event_type == 'orders.state-changed.v1':
            self.tx.row.side_effect = [order_row, order_row, order_row | {'revision': 2, 'state': 'payment_unknown'}]
            body = Transition(expected_revision=1, state='payment_unknown', reason='Test hold')
            result = await module.load('routes.py:transition')(order, body, self.request, actor, 'test-transition')
        else:
            assert event_type == 'orders.intake-recorded.v1'
            self.tx.row.return_value = order_row
            body = CustodyFact(expected_revision=1, actual_watch='Test watch', accessories=[],
                               location='Test intake', condition='Test condition',
                               occurred_at=self.tx.now, reason='Test custody')
            result = await module.load('routes.py:intake')(order, body, self.request, actor, 'test-intake')
        assert result['status'] == 'succeeded'

    async def identity(self, event_type):
        self.runtime('identity', 'identity')
        if event_type == 'identity.private-seller-reviewed.v1':
            record = self.load_module('identity', 'L02.private-review').load('routes.py:record')
            row = dict(id=uuid4(), application_id=uuid4(), applicant_id=uuid4(), reviewer_id=uuid4(),
                       application_revision=2, state='approved', revision=3)
            await record(self.tx, self.request, row['reviewer_id'], 'test-verdict', 'test-fingerprint',
                         row, 'Test review', event_type)
        elif event_type == 'identity.membership-changed.v1':
            await self.membership()
        else:
            await self.business(event_type)

    async def business(self, event_type):
        module = self.load_module('identity', 'L02.businesses')
        principal = self.principal('identity.businesses.manage')
        row = dict(id=uuid4(), public_name='Test dealer', kind='dealer', capabilities=['sales'],
                   state='active', revision=1, sample=True)
        if event_type == 'identity.business-onboarded.v1':
            onboard = module.load('routes.py:onboard')
            self.stub(onboard, lock_accounts=None, require_current=None)
            self.tx.row.side_effect = [
                None, row,
            ]
            body = module.load('routes.py:Onboard')(
                legal_name='Test dealer', public_name=row['public_name'], kind=row['kind'],
                capabilities=row['capabilities'], sample=True,
                assurance_reference='test-assurance', reason='Test onboarding',
            )
            await onboard(body, self.request, principal, 'test-onboarding')
        else:
            change = module.load('routes.py:change')
            self.stub(change, lock_accounts=None, require_current=None, affected_subjects=[], sync_business=None)
            self.tx.row.side_effect = [None, row, row | {'state': 'revoked', 'revision': 2}]
            body = module.load('routes.py:Change')(revision=1, state='revoked', reason='Test revocation')
            await change(row['id'], body, self.request, principal, 'test-status-change')

    async def membership(self):
        module = self.load_module('identity', 'L02.membership')
        grant = module.load('routes.py:grant')
        business = dict(kind='dealer', state='active', capabilities=['sales'])
        self.stub(grant, lock_accounts=None, require_current=None, sync_member=None)
        body = module.load('routes.py:Grant')(
            business_id=uuid4(), subject_id=uuid4(), capabilities=['business.stock.write'],
            intervention_scope='Stock updates', reason='Test membership',
        )
        self.tx.row.side_effect = [
            business, None, body.model_dump(exclude={'reason'}) | {'id': uuid4(), 'state': 'active', 'revision': 1},
        ]
        await grant(body, self.request, self.principal('identity.membership.manage'), 'test-membership')

    async def eligibility(self):
        directory = self.root / 'services/eligibility/modules/private-review'
        review = load_file(directory / 'review.py')
        repository = load_file(directory / 'repository.py').Repository
        case = uuid4()
        reviewer = uuid4()
        binding = Binding(
            subject_id=uuid4(), watch_id=uuid4(), organization_id=uuid4(), request_id=uuid4(),
            request_revision=1, consent_revision=1, quote_id=uuid4(), quote_revision=1,
            source_revision=1, commitment_id=uuid4(),
        )
        actor = Actor(actor_id=uuid4(), permissions={'eligibility.identity.assign'}, active=True)
        source = Source(
            case_id=case, binding=binding, active_identity=True, active_business=True, active_consent=True,
            accepted_quote=True, active_obligation=True, brand_approver_id=uuid4(),
            eligible_reviewers={reviewer}, evidence=None,
        )

        @asynccontextmanager
        async def fence(_token, _case):
            yield actor, source

        service = review.ReviewService(
            repository(self.tx, self.request.state.request_id), SimpleNamespace(fence=fence),
        )
        await service.command('test-review-session', Command(
            operation_id=uuid4(), case_id=case, expected_revision=0, assignment_revision=1,
            binding=binding, kind='reassign', reviewer_id=reviewer, reason='Test assignment',
        ))
