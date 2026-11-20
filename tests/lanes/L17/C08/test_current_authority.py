"""Current assessment exports freshly verified qualification bindings."""
import json
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
import sys

from uuid import UUID
from fastapi import HTTPException
import pytest
from service_app.modules import discover

MODULES = Path('/app/modules')
if not MODULES.is_dir():
    MODULES = Path(__file__).resolve().parents[4] / 'services/service-operations/modules'


@pytest.mark.asyncio
async def test_current_exports_fresh_authority(monkeypatch):
    module = next(item for item in discover(MODULES)
                  if item.id == 'L17.brand-assessment')
    current = module.load('transport.py:current')
    transport = sys.modules[current.__module__]
    saved = dict(claimant='test-assessor', organization_id='test-brand', subject_id='test-request',
                 watch_id='test-watch', watch_revision=2, request_revision=3,
                 assignment_revision=4, capability_revision=5, assessor_id='test-assessor',
                 reason='Private note', parts=['Private part'], operation_id='test-operation',
                 responsible_operator_id='test-owner', state='assessed', assessment_id='test-assessment', assessment_revision=1,
                 feasibility='feasible', explicit_scope=True, technical_summary='test-finding',
                 lines=[dict(id=str(UUID(int=10)).upper(), mandatory=True),
                        dict(id=str(UUID(int=11)), mandatory=True)],
                 source_assignment_revision=3, option_snapshots=[], qualified=False, assignment_current=False, approver_id='test-old-approver',
                 approval_assignment_current=False)
    facts = dict(request_state='submitted', assignment_revision=3, option_snapshots=[], qualified=True, assignment_current=True, approver_id='test-current-approver',
                 approval_assignment_current=True, buyer_id='test-buyer')

    reads = []

    class Store:
        db = None

        async def execute(self, query, bindings):
            assert 'JOIN l17_receipts' in query and bindings == ('test-assessment',)
            return SimpleNamespace(fetchone=lambda: [json.dumps(saved)])

        async def _read(self, *args):
            return saved

        async def authority(self, *args):
            reads.append(args)
            return facts

    @asynccontextmanager
    async def store_for(request):
        store = Store()
        store.db = store
        yield store

    monkeypatch.setattr(transport, 'service', lambda *args: None)
    monkeypatch.setattr(transport, 'store_for', store_for)
    result = await current('test-assessment', SimpleNamespace())
    for key in ('qualified', 'assignment_current', 'approver_id', 'approval_assignment_current'):
        assert result[key] == facts[key]
    assert result['line_ids'] == [str(UUID(int=10)), str(UUID(int=11))]
    assert result['lines'] == [dict(id=result['line_ids'][0], mandatory=True),
                               dict(id=result['line_ids'][1], mandatory=True)]
    assert set(result) == {
        'id', 'revision', 'request_id', 'request_revision', 'watch_id', 'watch_revision',
        'organization_id', 'assignment_revision', 'capability_revision', 'assessor_id',
        'technical_summary', 'buyer_id', 'brand_id', 'source_assignment_revision',
        'current', 'currency', 'status', 'qualified', 'assignment_current',
        'approver_id', 'approval_assignment_current', 'lines', 'line_ids',
    }
    assert len(reads) == 1
    facts['assignment_revision'] = 4
    with pytest.raises(HTTPException) as error:
        await current('test-assessment', SimpleNamespace())
    assert error.value.status_code == 409
    facts['assignment_revision'] = 3
    saved.pop('explicit_scope')
    with pytest.raises(HTTPException) as error:
        await current('test-assessment', SimpleNamespace())
    assert error.value.status_code == 409
    saved['explicit_scope'] = True
    submitted_lines = saved['lines']
    saved['lines'] = [submitted_lines[0], {**submitted_lines[1], 'mandatory': False}]
    saved['quote_ready'] = True
    with pytest.raises(HTTPException) as error:
        await current('test-assessment', SimpleNamespace())
    assert error.value.status_code == 409
    assert error.value.detail == {'code': 'assessment_not_quote_ready'}
    saved['lines'] = [dict(id=saved['assessment_id'], mandatory=True)]
    with pytest.raises(HTTPException) as error:
        await current('test-assessment', SimpleNamespace())
    assert error.value.status_code == 409
    assert error.value.detail == {'code': 'assessment_not_quote_ready'}
    line = submitted_lines[0]
    saved['lines'] = []
    with pytest.raises(HTTPException) as error:
        await current('test-assessment', SimpleNamespace())
    assert error.value.status_code == 409
    saved['lines'] = [{**line, 'id': 'test-invalid'}]
    with pytest.raises(HTTPException) as error:
        await current('test-assessment', SimpleNamespace())
    assert error.value.status_code == 409


@pytest.mark.asyncio
async def test_assessment_provider_requires_revision_bound_authority(monkeypatch):
    from datetime import datetime, timedelta, timezone

    module = next(item for item in discover(MODULES)
                  if item.id == 'L17.brand-assessment')
    provider = module.load('provider.py:Provider')
    actor, brand, subject, buyer, approver, reviewer, watch = (str(UUID(int=i)) for i in range(1, 8))
    now = datetime.now(timezone.utc)
    facts = dict(actor_id=actor, organization_id=brand, brand_id=brand, subject_id=subject,
                 buyer_id=buyer, approver_id=approver, quality_reviewer_id=reviewer, watch_id=watch,
                 assignment_revision=3, capability_revision=4, request_revision=5, watch_revision=6,
                 request_state='submitted', base_id='test-base', caliber_id='test-caliber',
                 active=True, technical=True, official_brand=True, qualified=True, assignment_current=True,
                 approval_assignment_current=True, checked_at=now, valid_until=now + timedelta(minutes=1),
                 option_snapshots=[dict(dimension=dimension, option_id=watch, option_revision=1)
                                   for dimension in ('color_finish', 'material_grade', 'movement',
                                                     'dial_hands_markers', 'finishing_package')])

    request_watch = {'watch_id': watch, 'watch_revision': 6}

    async def read(request, destination, path):
        assert destination == 'catalog'
        assert path == f'/internal/v2/customization-requests/{subject}?expected_revision=5'
        return dict(id=subject, brand_id=brand, buyer_id=buyer, status='submitted', revision=5, **request_watch,
                    configuration=dict(base_model='test-base', caliber='test-caliber', selections={
                        key: dict(option_id=watch, option_revision=1)
                        for key in ('color', 'material', 'movement', 'dial', 'sophistication')}))

    async def qualification(request, name, *scope):
        if name == 'assessment_qualification':
            assert scope == tuple(map(UUID, (actor, brand, subject)))
            return facts
        assert name == 'assessment_replacement_eligibility'
        assert scope == (*map(UUID, (actor, brand, subject, incumbent)), 3)
        return {**facts, **source_assignment}

    incumbent = str(UUID(int=9))
    source_assignment = dict(source_assignee_id=incumbent, source_assignment_current=True)

    business = {"kind": "brand", "revision": 4}

    async def official(request, organization, capability):
        assert organization == UUID(brand)
        assert capability == 'customization'
        return business

    monkeypatch.setattr(sys.modules[provider.__module__], 'internal_read', read)
    monkeypatch.setattr(sys.modules[provider.__module__], 'official_business', official)
    monkeypatch.setattr(sys.modules[provider.__module__], 'prerequisite', qualification)
    resolver = provider(None)
    assert (await resolver.resolve(actor, brand, subject))['assignment_revision'] == 3
    facts['assignment_current'] = False
    with pytest.raises(ConnectionError):
        await resolver.resolve(actor, brand, subject)
    eligible = await resolver.replacement(actor, brand, subject, incumbent, 3)
    assert eligible['assignment_current'] is False
    source_assignment['source_assignment_current'] = False
    with pytest.raises(ConnectionError):
        await resolver.replacement(actor, brand, subject, incumbent, 3)
    facts['assignment_current'] = True
    business['revision'] = 5
    with pytest.raises(ConnectionError):
        await resolver.resolve(actor, brand, subject)
    business['revision'] = 4
    request_watch['watch_id'] = str(UUID(int=9))
    with pytest.raises(ConnectionError):
        await resolver.resolve(actor, brand, subject)
    request_watch.clear()
    assert (await resolver.resolve(actor, brand, subject))['watch_id'] == watch
    request_watch.update(watch_id=watch, watch_revision=7)
    with pytest.raises(ConnectionError):
        await resolver.resolve(actor, brand, subject)
    request_watch['watch_revision'] = 6
    del facts['assignment_revision']
    with pytest.raises(ConnectionError):
        await resolver.resolve(actor, brand, subject)


@pytest.mark.asyncio
@pytest.mark.parametrize('field', ['request_revision', 'capability_revision'])
async def test_lookup_redacts_retained_assessment_after_source_revision(field):
    module = next(item for item in discover(MODULES) if item.id == 'L17.brand-assessment')
    saved = dict(actor_id='test-assessor', claimant='test-assessor', organization_id='test-brand',
                 subject_id='test-request', watch_id='test-watch', watch_revision=1,
                 request_revision=1, capability_revision=1, assignment_revision=1,
                 source_assignment_revision=1, state='assessed', limitations='Private findings')
    retained = json.dumps(saved)
    facts = {**saved, field: 2, 'base_id': 'test-base', 'caliber_id': 'test-caliber',
             'option_snapshots': []}

    class Database:
        async def execute(self, query, *args):
            assert query.startswith('SELECT')
            return SimpleNamespace(fetchone=lambda: [retained])

    async def resolve(*args, **kwargs):
        return facts

    store = module.load('postgres.py:Store')(Database(), resolve)
    store.authority = resolve
    result = await store.lookup(saved['actor_id'], saved['organization_id'], saved['subject_id'],
                                'test-operation')
    assert result['state'] == 'revised'
    assert result['current_' + field] == 2
    assert 'limitations' not in result
    assert json.loads(retained) == saved


@pytest.mark.asyncio
async def test_pending_correction_keeps_followup_after_request_revision_advances():
    module = next(item for item in discover(MODULES) if item.id == 'L17.brand-assessment')
    saved = dict(actor_id='test-assessor', claimant='test-assessor', organization_id='test-brand',
                 subject_id='test-request', watch_id='test-watch', watch_revision=1,
                 request_revision=1, capability_revision=1, assignment_revision=1,
                 source_assignment_revision=1, state='correction_pending',
                 operation_id='test-correction', pending_reason='catalog_receipt',
                 next_actor='catalog', responsible_operator_id='test-owner',
                 next_action='recover_catalog_receipt', next_review_at='2026-11-18T12:00:00Z',
                 escalation_at='2026-11-19T12:00:00Z', reason='Private findings')
    facts = {**saved, 'request_revision': 2, 'base_id': 'test-base',
             'caliber_id': 'test-caliber', 'option_snapshots': []}

    class Database:
        async def execute(self, query, *args):
            assert query.startswith('SELECT')
            return SimpleNamespace(fetchone=lambda: [json.dumps(saved)])

    store = module.load('postgres.py:Store')(Database(), None)
    result = await store._read(saved['actor_id'], saved['organization_id'], saved['subject_id'], facts)
    for key in ('state', 'operation_id', 'pending_reason', 'next_actor', 'responsible_operator_id',
                'next_action', 'next_review_at', 'escalation_at'):
        assert result[key] == saved[key]
    assert result['current_request_revision'] == 2
    assert not result['quote_ready']
    assert 'reason' not in result


@pytest.mark.asyncio
async def test_replacement_reads_claim_without_private_handoff_fields():
    module = next(item for item in discover(MODULES) if item.id == 'L17.brand-assessment')
    original, replacement = 'test-original', 'test-replacement'
    saved = dict(
        schema_version='brand-assessment.v1', subject_id='test-request',
        organization_id='test-brand', actor_id=original, claimant=replacement, kind='reassign',
        watch_id='test-watch', watch_revision=2, request_revision=3, capability_revision=4,
        revision=6, assignment_revision=5, source_assignment_revision=9,
        operation_id='test-handoff', expected_revision=5, state='claimed', next_actor=original,
        reason='Private reason', parts=['Private part'], limitations='Private limitation',
        technical_summary='Private findings', lead_time_basis='Private estimate',
    )
    facts = dict(watch_id='test-watch', watch_revision=2, request_revision=3, capability_revision=4,
                 assignment_revision=9, base_id='test-base', caliber_id='test-caliber',
                 option_snapshots=[])

    class Database:
        async def execute(self, *args):
            return SimpleNamespace(fetchone=lambda: [json.dumps(saved)])

    store = module.load('postgres.py:Store')(Database(), None)
    claim = await store._read(replacement, saved['organization_id'], saved['subject_id'], facts)
    assert claim['actor_id'] == claim['claimant'] == claim['next_actor'] == replacement
    assert claim['state'] == 'claimed' and claim['quote_ready'] is False
    assert (claim['revision'], claim['assignment_revision']) == (6, 5)
    assert {'operation_id', 'reason', 'parts', 'limitations', 'technical_summary',
            'lead_time_basis'}.isdisjoint(claim)
