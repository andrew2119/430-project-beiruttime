"""The brand assessment store on PostgreSQL: the same journeys the SQLite store proved, now durable and shared."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from bt_contracts_core.errors import PublicError
from pydantic import ValidationError
from bt_runtime.app import db
from bt_runtime.modules import discover
from bt_contracts.service.brand_assessment.v1 import Command

ROOT = Path(__file__).resolve().parents[4]
MODULE = next(item for item in discover(ROOT / 'services/service-operations/modules') if item.id == 'L17.brand-assessment')
Assessment = MODULE.load('service.py:Assessment')
Rejected = MODULE.load('service.py:Rejected')
deliver_one = MODULE.load('delivery.py:deliver_one')
router_for = MODULE.load('routes.py:router_for')


async def responsible(*args):
    return 'responsible-person'


class Journey:
    def __init__(self, pool, url):
        self.pool, self.url = pool, url
        self.facts = dict(active=True, technical=True, official_brand=True, organization_id='brand',
                          actor_id='staff', subject_id='request', brand_id='brand', approver_id='approver', quality_reviewer_id='quality',
                          request_state='submitted', base_id='base', caliber_id='caliber',
                          option_snapshots=[dict(dimension=d, option_id=d + '-option', option_revision=1) for d in
                                            ['color_finish', 'material_grade', 'movement', 'dial_hands_markers', 'finishing_package']],
                          request_revision=1, watch_id='watch', capability_revision=1)
        self.store = Assessment(pool, self.resolve, responsible)

    async def resolve(self, actor, organization, subject):
        return {**self.facts, 'actor_id': actor}

    async def restart(self):
        """A new process: a fresh pool and a fresh store over the same database."""
        await self.pool.close()
        self.pool = await db.create_pool(self.url)
        self.store = Assessment(self.pool, self.resolve, responsible)

    async def value(self, sql, *args):
        async with self.pool.acquire() as conn:
            return await conn.fetchval(sql, *args)


def command(**changes):
    return Command(**{**dict(schema_version='brand-assessment.v1', operation_id='operation-1',
        subject_id='request', watch_id='watch', actor_id='staff', organization_id='brand',
        expected_revision=0, request_revision=1, assignment_revision=0, capability_revision=1,
        kind='claim'), **changes})


@pytest_asyncio.fixture
async def journey(database_url):
    item = Journey(await db.create_pool(database_url), database_url)
    yield item
    await item.pool.close()


@pytest.mark.asyncio
async def test_restart_duplicate_and_conflict(journey):
    c = command()
    result = await journey.store.command(c)
    await journey.restart()
    assert result == await journey.store.command(c)
    with pytest.raises(Rejected):
        await journey.store.command(command(reason='changed'))


@pytest.mark.asyncio
async def test_current_scope_and_revision(journey):
    for change in ({'organization_id': 'other'}, {'request_revision': 2}, {'capability_revision': 2}):
        with pytest.raises(Rejected):
            await journey.store.command(command(**change))
    journey.facts['technical'] = False
    with pytest.raises(Rejected):
        await journey.store.command(command())


@pytest.mark.asyncio
async def test_old_assignee(journey):
    await journey.store.command(command())
    reassign = command(operation_id='operation-2', kind='reassign', replacement_id='next', expected_revision=1, assignment_revision=1)
    await journey.store.command(reassign)
    receipt = await journey.store.command(reassign)
    assert receipt['claimant'] == 'next'
    assert 'limitations' not in receipt
    with pytest.raises(Rejected):
        await journey.store.lookup('staff', 'brand', 'request', 'operation-1')
    with pytest.raises(Rejected):
        await journey.store.command(command())
    with pytest.raises(Rejected):
        await journey.store.command(command(operation_id='operation-3', kind='assess', expected_revision=2, assignment_revision=2))


@pytest.mark.asyncio
async def test_correction_preserves_history_and_blocks_stale(journey):
    await journey.store.command(command())
    c = command(operation_id='operation-2', kind='correct', reason='Change material', expected_revision=1, assignment_revision=1)
    assert (await journey.store.command(c))['state'] == 'correction_pending'
    assert (await journey.store.command(c))['state'] == 'correction_pending'
    await journey.store.catalog_receipt('operation-2', 'request', 1, 2)
    await journey.store.catalog_receipt('operation-2', 'request', 1, 2)
    assert await journey.value('SELECT count(*) FROM l17_assessment_history') == 3
    recovered = await journey.store.lookup('staff', 'brand', 'request', 'operation-2')
    assert recovered['state'] == 'correction'
    assert 'reason' not in recovered
    journey.facts['request_revision'] = 2
    current = await journey.store.read('staff', 'brand', 'request')
    assert current['state'] == 'correction' and 'reason' not in current
    with pytest.raises(Rejected):
        await journey.store.command(command(operation_id='operation-3', expected_revision=3, assignment_revision=2))


@pytest.mark.asyncio
async def test_assessment_requires_actual_basis(journey):
    await journey.store.command(command())
    with pytest.raises(Rejected):
        await journey.store.command(command(operation_id='operation-2', kind='assess', expected_revision=1, assignment_revision=1))
    r = await journey.store.command(command(operation_id='operation-2', kind='assess', expected_revision=1, assignment_revision=1,
        feasibility='manual', limitations='Case fit requires measurement', lead_time_basis='Supplier confirmation required'))
    assert r['state'] == 'assessed'


@pytest.mark.asyncio
async def test_independence_and_wrong_subject(journey):
    for change in ({'approver_id': 'staff'}, {'quality_reviewer_id': 'staff'}, {'subject_id': 'other'}, {'brand_id': 'other'}, {'option_snapshots': []}):
        old = dict(journey.facts)
        journey.facts.update(change)
        with pytest.raises(Rejected):
            await journey.store.command(command())
        journey.facts = old


@pytest.mark.asyncio
async def test_routes_bind_authenticated_actor(journey):
    async def identity():
        return SimpleNamespace(actor_id='staff', organization_id='brand')
    app = FastAPI()
    app.add_exception_handler(PublicError, lambda request, error: JSONResponse({'code': error.code}, status_code=error.status))
    app.include_router(router_for(lambda: journey.store, Command, identity))
    calls = []

    async def recorded(body):
        calls.append(body)
        return {'state': 'claimed'}
    journey.store.command = recorded
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://local') as client:
        response = await client.post('/v1/brand-assessments/request/commands', json=command(actor_id='other').model_dump())
        assert response.status_code == 403 and response.json() == {'code': 'denied'}
        assert calls == []
        response = await client.post('/v1/brand-assessments/request/commands', json=command().model_dump())
        assert response.status_code == 200


class TimingOut:
    def __init__(self, fail=True):
        self.fail, self.operations = fail, []

    async def request_correction(self, body):
        self.operations.append(body['operation_id'])
        if self.fail:
            raise TimeoutError()
        return dict(state='revised', operation_id=body['operation_id'], brand_id='brand', watch_id='watch',
                    request_id='request', previous_revision=1, request_revision=2)


@pytest.mark.asyncio
async def test_delivery_timeout_then_matching_receipt(journey):
    now = datetime(2026, 11, 16, tzinfo=timezone.utc)
    await journey.store.command(command())
    await journey.store.command(command(operation_id='operation-2', kind='correct', reason='Revise finish', expected_revision=1, assignment_revision=1))
    catalog = TimingOut()
    assert not await deliver_one(journey.store, catalog, now)
    now += timedelta(minutes=1)
    catalog.fail = False
    assert await deliver_one(journey.store, catalog, now)
    assert not await deliver_one(journey.store, catalog, now)
    assert catalog.operations == ['operation-2', 'operation-2']


@pytest.mark.asyncio
async def test_revised_scope_requires_new_claim(journey):
    await journey.store.command(command())
    journey.facts['request_revision'] = 2
    current = await journey.store.read('staff', 'brand', 'request')
    assert current['request_revision'] == 1 and current['current_request_revision'] == 2
    assert current['state'] == 'revised' and 'option_snapshots' not in current
    with pytest.raises(Rejected):
        await journey.store.command(command(operation_id='operation-2', kind='assess', request_revision=2, expected_revision=1, assignment_revision=1))
    r = await journey.store.command(command(operation_id='operation-2', kind='claim', request_revision=2, expected_revision=1, assignment_revision=1))
    assert r['assignment_revision'] == 2


@pytest.mark.asyncio
async def test_released_read_is_summary_only(journey):
    await journey.store.command(command())
    await journey.store.command(command(operation_id='operation-2', kind='release', expected_revision=1, assignment_revision=1, reason='Private note'))
    assert 'reason' not in await journey.store.read('next', 'brand', 'request')
    with pytest.raises(Rejected):
        await journey.store.lookup('staff', 'brand', 'request', 'operation-1')


@pytest.mark.asyncio
async def test_capability_change_invalidates_assessment_identity(journey):
    await journey.store.command(command())
    assessment = await journey.store.command(command(operation_id='operation-2', kind='assess', expected_revision=1,
        assignment_revision=1, feasibility='manual', limitations='Measurement needed', lead_time_basis='Parts check'))
    assert assessment['assessment_id']
    journey.facts['capability_revision'] = 2
    current = await journey.store.read('staff', 'brand', 'request')
    assert current['state'] == 'revised'
    assert current['capability_revision'] == 1 and current['current_capability_revision'] == 2
    assert 'assessment_id' not in current
    claimed = await journey.store.command(command(operation_id='operation-3', expected_revision=2, assignment_revision=1, capability_revision=2))
    assert 'assessment_id' not in claimed


@pytest.mark.asyncio
async def test_retry_boundary_and_durable_final_owner(journey):
    now = datetime(2026, 11, 16, tzinfo=timezone.utc)
    await journey.store.command(command())
    await journey.store.command(command(operation_id='operation-2', kind='correct', reason='Revise finish', expected_revision=1, assignment_revision=1))
    catalog = TimingOut()
    await deliver_one(journey.store, catalog, now)
    await deliver_one(journey.store, catalog, now + timedelta(seconds=29, microseconds=999999))
    assert len(catalog.operations) == 1
    await deliver_one(journey.store, catalog, now + timedelta(seconds=30))
    assert len(catalog.operations) == 2
    async with journey.pool.acquire() as conn:
        await conn.execute("UPDATE l17_assessment_outbox SET attempts=4,next_at='-infinity'")
    await deliver_one(journey.store, catalog, now + timedelta(seconds=31))
    await journey.restart()
    retained = await journey.store.lookup('staff', 'brand', 'request', 'operation-2')
    assert retained['next_actor'] == 'responsible-person'
    assert retained['responsible_operator_id'] == 'responsible-person'
    assert retained['next_action'] == 'recover_catalog_receipt'
    assert retained['escalation_at']
    assert retained['pending_reason'] == 'catalog_unavailable'
    assert not await deliver_one(journey.store, catalog, now + timedelta(days=1))


def test_all_command_part_bounds():
    for kind in ('claim', 'release', 'reassign', 'correct', 'assess'):
        command(kind=kind, parts=['p' * 300])
        for size in (0, 301, 1000000):
            with pytest.raises(ValidationError):
                command(kind=kind, parts=['p' * size])


@pytest.mark.asyncio
async def test_followup_assignment_survives_restart(journey):
    await journey.store.command(command())
    c = command(operation_id='operation-2', kind='correct', reason='Revise finish', expected_revision=1, assignment_revision=1)
    first = await journey.store.command(c)
    assert first['responsible_operator_id'] == 'responsible-person'
    assert first['next_action'] == 'recover_catalog_receipt'
    assert datetime.fromisoformat(first['escalation_at']) - datetime.fromisoformat(first['next_review_at']) == timedelta(hours=24)
    await journey.restart()
    assert await journey.store.command(c) == first
    await journey.store.catalog_receipt('operation-2', 'request', 1, 2)
    record = json.loads(await journey.value('SELECT body FROM l17_assessment_records'))
    for key in ('responsible_operator_id', 'next_action', 'escalation_at'):
        assert key not in record


@pytest.mark.asyncio
async def test_recovery_redacts_changed_source_without_rewriting_history(journey):
    await journey.store.command(command())
    c = command(operation_id='operation-2', kind='assess', expected_revision=1, assignment_revision=1, feasibility='manual',
                parts=['spring'], limitations='Private measurement', lead_time_basis='Supplier check')
    saved = await journey.store.command(c)
    for field in ('request_revision', 'capability_revision'):
        journey.facts[field] = 2
        for recovered in (await journey.store.read('staff', 'brand', 'request'),
                          await journey.store.lookup('staff', 'brand', 'request', c.operation_id),
                          await journey.store.command(c)):
            assert recovered['state'] == 'revised'
            assert recovered['operation_id'] == c.operation_id
            for private in ('assessment_id', 'assessment_revision', 'assessor_id', 'feasibility', 'parts', 'limitations', 'lead_time_basis'):
                assert private not in recovered
        assert json.loads(await journey.value('SELECT body FROM l17_assessment_receipts WHERE operation_id=$1', c.operation_id)) == saved
        assert await journey.value('SELECT count(*) FROM l17_assessment_history') == 2
        journey.facts[field] = 1


@pytest.mark.asyncio
async def test_lookup_uses_one_current_authority_snapshot(journey):
    await journey.store.command(command())
    await journey.store.command(command(operation_id='operation-2', kind='assess', expected_revision=1,
        assignment_revision=1, feasibility='manual', limitations='Measurement', lead_time_basis='Parts check'))
    calls = []

    async def resolve(actor, organization, subject):
        calls.append(subject)
        return {**await journey.resolve(actor, organization, subject), 'request_revision': len(calls) + 1}
    journey.store.resolve = resolve
    result = await journey.store.lookup('staff', 'brand', 'request', 'operation-2')
    assert calls == ['request']
    assert result['state'] == 'revised' and 'assessment_id' not in result


@pytest.mark.asyncio
async def test_watch_change_requires_fresh_claim(journey):
    await journey.store.command(command())
    await journey.store.command(command(operation_id='operation-2', kind='assess', expected_revision=1,
        assignment_revision=1, feasibility='manual', limitations='Measurement', lead_time_basis='Parts'))
    journey.facts['watch_id'] = 'new-watch'
    current = await journey.store.read('staff', 'brand', 'request')
    assert current['state'] == 'revised' and 'assessment_id' not in current
    assert current['current_watch_id'] == 'new-watch'
    with pytest.raises(Rejected):
        await journey.store.command(command(operation_id='operation-3', kind='assess', watch_id='new-watch',
            expected_revision=2, assignment_revision=1, feasibility='manual', limitations='New', lead_time_basis='New'))
    claimed = await journey.store.command(command(operation_id='operation-3', watch_id='new-watch', expected_revision=2, assignment_revision=1))
    assert claimed['assignment_revision'] == 2 and 'assessment_id' not in claimed


@pytest.mark.asyncio
async def test_missing_followup_rolls_back_correction(journey):
    await journey.store.command(command())
    for owner in (None, '', ' ', 'x' * 101):
        async def assign(*args, owner=owner):
            return owner
        journey.store.assign_followup = assign
        with pytest.raises(Rejected, match='unavailable'):
            await journey.store.command(command(operation_id='operation-2', kind='correct', reason='Revise', expected_revision=1, assignment_revision=1))
        assert (await journey.store.read('staff', 'brand', 'request'))['state'] == 'claimed'
        assert await journey.value('SELECT count(*) FROM l17_assessment_outbox') == 0
        assert await journey.value('SELECT count(*) FROM l17_assessment_receipts') == 1


@pytest.mark.asyncio
async def test_followup_timeout_is_unavailable_without_receipt(journey):
    await journey.store.command(command())

    async def unavailable(*args):
        raise TimeoutError()
    journey.store.assign_followup = unavailable
    with pytest.raises(Rejected, match='unavailable'):
        await journey.store.command(command(operation_id='operation-2', kind='correct', reason='Revise', expected_revision=1, assignment_revision=1))
    assert await journey.value('SELECT count(*) FROM l17_assessment_outbox') == 0


@pytest.mark.asyncio
async def test_slow_followup_is_bounded_and_holds_no_lock(journey):
    """The follow-up provider is asked before any database lock, and a slow answer is cut off as unavailable."""
    await journey.store.command(command())

    async def slow(*args):
        await asyncio.sleep(5)
    journey.store.assign_followup = slow
    started = asyncio.get_running_loop().time()
    correction = asyncio.create_task(journey.store.command(command(operation_id='operation-2', kind='correct', reason='Revise',
                                                                   expected_revision=1, assignment_revision=1)))
    await asyncio.sleep(0.2)
    released = await journey.store.command(command(operation_id='operation-3', kind='release', expected_revision=1, assignment_revision=1))
    assert released['state'] == 'submitted'
    with pytest.raises(Rejected, match='unavailable'):
        await correction
    assert asyncio.get_running_loop().time() - started < 2.5
    assert await journey.value('SELECT count(*) FROM l17_assessment_outbox') == 0


@pytest.mark.asyncio
async def test_concurrent_final_attempt_is_reserved_once(journey):
    await journey.store.command(command())
    await journey.store.command(command(operation_id='operation-2', kind='correct', reason='Revise', expected_revision=1, assignment_revision=1))
    async with journey.pool.acquire() as conn:
        await conn.execute("UPDATE l17_assessment_outbox SET attempts=4,next_at='-infinity'")
    catalog = TimingOut()
    pools = [await db.create_pool(journey.url) for _ in range(2)]
    try:
        stores = [Assessment(pool, journey.resolve) for pool in pools]
        now = datetime(2026, 11, 17, tzinfo=timezone.utc)
        await asyncio.gather(*(deliver_one(store, catalog, now) for store in stores))
    finally:
        for pool in pools:
            await pool.close()
    assert catalog.operations == ['operation-2']
    assert await journey.value('SELECT attempts FROM l17_assessment_outbox') == 5
