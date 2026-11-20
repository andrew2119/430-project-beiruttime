"""Preparation claims and immutable acknowledgements on native storage."""
import json
import sys
from types import SimpleNamespace
from contextlib import asynccontextmanager
from pathlib import Path
from bt_contracts.catalog.request_drafts import v2 as request_contract
from uuid import UUID
from datetime import datetime, timedelta, timezone
import pytest
from fastapi import HTTPException
from service_app.modules import discover
from bt_runtime.app.db import create_pool, migrate, unit_of_work
from bt_contracts.service.brand_assessment.v1 import Command

MODULES = Path('/app/modules')
if not MODULES.is_dir():
    MODULES = Path(__file__).resolve().parents[4] / 'services/service-operations/modules'


@pytest.mark.asyncio
async def test_reassigned_claim_can_be_replaced_without_revealing_findings(database_url):
    module = next(item for item in discover(MODULES) if item.id == 'L17.brand-assessment')
    pool = await create_pool(database_url)
    rejected = module.load('postgres.py:Rejected')
    original, replacement, organization, subject, watch = (str(UUID(int=i)) for i in range(1, 6))
    facts = dict(active=True, technical=True, official_brand=True, organization_id=organization,
                 actor_id=original, subject_id=subject, brand_id=organization, approver_id='test-approver',
                 quality_reviewer_id='test-reviewer', request_state='submitted', base_id='test-base',
                 caliber_id='test-caliber', request_revision=1, watch_id=watch, watch_revision=1,
                 capability_revision=1, assignment_revision=3,
                 option_snapshots=[dict(dimension=dimension, option_id=watch, option_revision=1)
                                   for dimension in module.load('postgres.py:CORRECTION_DIMENSIONS')])

    async def resolve(actor, *_):
        return facts if actor == facts['actor_id'] else None

    command = Command(schema_version='brand-assessment.v1', operation_id='test-claim',
                      subject_id=subject, watch_id=watch, actor_id=original, organization_id=organization,
                      expected_revision=0, request_revision=1, assignment_revision=0, capability_revision=1, kind='claim')
    try:
        async with unit_of_work(pool) as tx:
            store = module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve)
            await store.command(command)
            assessment = command.model_copy(update=dict(operation_id='test-assessment',
                expected_revision=1, assignment_revision=1, kind='assess', feasibility='manual',
                limitations='Private findings', lead_time_basis='Private estimate'))
            await store.command(assessment)
            facts.update(actor_id=replacement)
            with pytest.raises(rejected, match='denied'):
                await store.read(replacement, organization, subject)
            facts.update(assignment_revision=4)
            current = await store.read(replacement, organization, subject)
            assert current['state'] == 'revised' and current['claimant'] is None
            assert 'limitations' not in current and 'assessment_id' not in current
            with pytest.raises(rejected, match='denied'):
                await store.lookup(replacement, organization, subject, assessment.operation_id)
            claimed = await store.command(command.model_copy(update=dict(operation_id='test-replacement',
                actor_id=replacement, expected_revision=current['revision'],
                assignment_revision=current['assignment_revision'])))
            assert claimed['claimant'] == replacement and claimed['source_assignment_revision'] == 4
            assert claimed['limitations'] == '' and 'assessment_id' not in claimed
            with pytest.raises(rejected, match='unavailable'):
                await store.read(original, organization, subject)
    finally:
        await pool.close()



@pytest.mark.asyncio
@pytest.mark.parametrize(('explicit_scope', 'commit_attempt'), [(False, 1), (True, 5)])
async def test_assessment_claim_receipt_and_revision(
        database_url, database_owner_url, monkeypatch, explicit_scope, commit_attempt):
    modules = MODULES
    await migrate(database_owner_url, modules)
    module = next(item for item in discover(modules) if item.id == 'L17.brand-assessment')
    pool = await create_pool(database_url)
    request = json.loads((Path(request_contract.__file__).with_name('fixtures') / 'request.v2.json').read_text())['request']
    configuration = request['configuration']
    dimensions = module.load('postgres.py:CORRECTION_DIMENSIONS')
    facts = dict(active=True, technical=True, official_brand=True, organization_id=request['brand_id'],
                 actor_id='test-assessor', subject_id=request['id'], brand_id=request['brand_id'],
                 approver_id='test-approver', quality_reviewer_id='test-reviewer', request_state='submitted',
                 base_id=configuration['base_model'], caliber_id=configuration['caliber'], buyer_id=request['buyer_id'], request_revision=1, watch_id='test-watch', watch_revision=1, capability_revision=1, assignment_revision=3,
                 option_snapshots=[dict(dimension=dimension, option_id=selection['option_id'],
                                        option_revision=selection['option_revision'])
                                   for dimension, key in dimensions.items()
                                   for selection in [configuration['selections'][key]]])

    async def resolve(*args):
        return facts

    async def followup(*args):
        return 'test-responsible'

    command = Command(schema_version='brand-assessment.v1', operation_id='test-operation-claim',
                      subject_id=request['id'], watch_id='test-watch', actor_id='test-assessor', organization_id=request['brand_id'],
                      expected_revision=0, request_revision=1, assignment_revision=0, capability_revision=1, kind='claim')
    try:
        async with unit_of_work(pool, lock_key='test-assessment') as tx:
            store = module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve)
            receipt = await store.command(command)
            assert receipt['state'] == 'claimed'
        async with unit_of_work(pool, lock_key='test-assessment') as tx:
            store = module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve)
            assert await store.command(command) == receipt
            changed = command.model_copy(update={'reason':'test-changed'})
            with pytest.raises(module.load('postgres.py:Rejected')):
                await store.command(changed)
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT count(*) FROM l17_receipts') == 1
            assert await tx.fetchval('SELECT count(*) FROM l17_history') == 1
        async with unit_of_work(pool, lock_key='test-assessment') as tx:
            store = module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve)
            assert (await store.read(command.actor_id, command.organization_id, command.subject_id))['watch_revision'] == 1
            facts['watch_revision'] = 2
            revised = await store.read(command.actor_id, command.organization_id, command.subject_id)
            assert revised['state'] == 'revised'
            assert revised['current_watch_revision'] == 2
            assert (await store.command(command))['state'] == 'revised'
            assert await store.lookup(command.actor_id, command.organization_id,
                                      command.subject_id, command.operation_id) == store.recover(receipt, facts, revised)
            retained = (await store.db.execute(
                'SELECT body FROM l17_receipts WHERE operation=?', (command.operation_id,))).fetchone()
            assert json.loads(retained[0]) == receipt
            facts['watch_revision'] = 1
        assessment = command.model_copy(update=dict(operation_id='test-operation-assess',
            expected_revision=1, assignment_revision=1, kind='assess', feasibility='feasible',
            limitations='test-inspection findings', lead_time_basis='test-delivery basis',
            parts=['test-part']))
        async with unit_of_work(pool, lock_key='test-assessment') as tx:
            store = module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve)
            with pytest.raises(module.load('postgres.py:Rejected'), match='assessment_scope_required'):
                await store.command(assessment.model_copy(update={'technical_summary': 'Test findings'}))
            assert await store.lookup(command.actor_id, command.organization_id,
                                      command.subject_id, assessment.operation_id) is None
            assessed = await store.command(assessment)
            assert assessed['state'] == 'assessed' and assessed['parts'] == assessment.parts
            assert assessed['feasibility'] == 'feasible'
            assert assessed['limitations'] == assessment.limitations
            assert assessed['lead_time_basis'] == assessment.lead_time_basis
            assert assessed['technical_summary'] == ''
            assert assessed['lines'] == []
            assert assessed['explicit_scope'] is False
            assert assessed['quote_ready'] is False
            assert await store.command(assessment) == assessed
            assert await store.lookup(command.actor_id, command.organization_id,
                                      command.subject_id, assessment.operation_id) == assessed
            assert (await store.read(command.actor_id, command.organization_id,
                                     command.subject_id))['quote_ready'] is False
        scope = {
            'technical_summary': 'Case and dial clearances measured',
            'lines': [{'id': str(UUID(int=70)), 'label': 'Inspect dial clearance',
                       'kind': 'labor', 'mandatory': True}],
        } if explicit_scope else {}
        completed = Command.model_validate({
            **assessment.model_dump(), **scope, 'operation_id': 'test-complete-assessment',
            'expected_revision': 2, 'feasibility': 'feasible',
        })
        async with unit_of_work(pool, lock_key='test-assessment') as tx:
            store = module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve)
            if explicit_scope:
                optional = Command.model_validate({
                    **completed.model_dump(),
                    'lines': [{**scope['lines'][0], 'mandatory': False}],
                })
                with pytest.raises(module.load('postgres.py:Rejected'), match='optional_scope_not_allowed'):
                    await store.command(optional)
                assert await store.lookup(command.actor_id, command.organization_id,
                                          command.subject_id, optional.operation_id) is None
            saved = await store.command(completed)
            assert saved['quote_ready'] is explicit_scope
            assert await store.command(completed) == saved
            current = await store.read(command.actor_id, command.organization_id, command.subject_id)
            assert current['quote_ready'] is explicit_scope
            assert current['assessment_id'] == saved['assessment_id'] != assessed['assessment_id']
            if explicit_scope:
                assert current['technical_summary'] == completed.technical_summary
                assert current['lines'] == completed.model_dump()['lines']
            else:
                assert current['lines'] == []
                assert current['technical_summary'] == ''
        export = module.load('transport.py:current')
        transport = sys.modules[export.__module__]
        monkeypatch.setattr(transport.Provider, 'resolve', lambda self, *args: resolve(*args))
        monkeypatch.setattr(transport, 'service', lambda request, allowed: 'pricing')
        request_scope = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
        facts.update(qualified=True, assignment_current=True, approval_assignment_current=True)
        if explicit_scope:
            exported = await export(saved['assessment_id'], request_scope)
            assert exported['status'] == 'feasible' and exported['current']
            assert exported['request_id'] == completed.subject_id
            assert exported['line_ids'] == [line['id'] for line in saved['lines']]
            assert exported['technical_summary'] == saved['technical_summary']
            assert not {'parts', 'limitations', 'lead_time_basis'} & exported.keys()
        else:
            with pytest.raises(HTTPException) as error:
                await export(saved['assessment_id'], request_scope)
            assert error.value.status_code == 409
            assert error.value.detail == {'code': 'assessment_not_quote_ready'}
        correction = command.model_copy(update={'operation_id': 'test-operation-correct',
            'expected_revision': 3, 'assignment_revision': 1, 'kind': 'correct', 'reason': 'test-correction'})
        for invalid_key in ('test operation', 'test/operation', 'test-opération', 'test-operation\n'):
            async with unit_of_work(pool, lock_key='test-assessment') as tx:
                store = module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve, followup)
                invalid = correction.model_copy(update={'operation_id': invalid_key})
                with pytest.raises(module.load('postgres.py:Rejected'), match='invalid_correction_key'):
                    await store.command(invalid)
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT count(*) FROM l17_outbox') == 0
            assert await tx.fetchval('SELECT count(*) FROM l17_receipts') == 3
        async with unit_of_work(pool, lock_key='test-assessment') as tx:
            store = module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve, followup)
            original = await store.command(correction)
        recover = module.load('recovery.py:recover')
        sent = []

        @asynccontextmanager
        async def store_for():
            async with unit_of_work(pool, lock_key='test-assessment') as tx:
                yield module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve, followup)

        async def send(actor, subject, brand, operation, body):
            sent.append((subject, brand, operation, body))
            assert (actor, subject, brand, operation) == (
                command.actor_id, request['id'], request['brand_id'], correction.operation_id)
            assert body['expected_revision'] == 1 and body['reason'] == correction.reason
            async with pool.acquire() as tx:
                assert await tx.fetchval('SELECT attempts FROM l17_outbox') == min(len(sent), commit_attempt)
            if len(sent) == commit_attempt:
                facts['request_revision'] = 2
            if len(sent) <= commit_attempt:
                raise ConnectionError('test-lost-acknowledgement')
            return dict(operation_id=operation, watch_id=command.watch_id,
                        acknowledgement=dict(id=str(UUID(int=50)), status='succeeded',
                                             resource_id=subject, request={**request, 'revision': 2}))

        now = datetime.now(timezone.utc)
        args = (store_for, command.actor_id, command.organization_id,
                command.subject_id, correction.operation_id, send)
        delays = [0, 30, 90, 180, 300][:commit_attempt]
        for delay in delays:
            pending = await recover(*args, now + timedelta(seconds=delay))
            assert pending['state'] == 'correction_pending'
        assert pending['current_request_revision'] == 2
        for key in ('operation_id', 'responsible_operator_id', 'next_action',
                    'next_review_at', 'escalation_at'):
            assert pending[key] == original[key]
        if commit_attempt == 1:
            assert await recover(*args, now + timedelta(seconds=1)) == pending
            assert len(sent) == 1
        else:
            assert pending['next_actor'] == original['responsible_operator_id']
        async with store_for() as store:
            assert await store.lookup(correction.actor_id, correction.organization_id,
                                      correction.subject_id, correction.operation_id) == original
        result = await recover(*args, now + timedelta(seconds=delays[-1] + 31))
        assert len(sent) == commit_attempt + 1
        assert all(attempt == sent[0] for attempt in sent)
        assert result['state'] == 'correction'
        await recover(*args, now + timedelta(seconds=delays[-1] + 32))
        assert len(sent) == commit_attempt + 1
        async with unit_of_work(pool, lock_key='test-assessment') as tx:
            store = module.load('postgres.py:Store')(module.load('database.py:Database')(tx), resolve)
            assert await store.lookup(correction.actor_id, correction.organization_id,
                                      correction.subject_id, correction.operation_id) == original
        async with pool.acquire() as tx:
            retained = await tx.fetchval('SELECT body FROM l17_receipts WHERE operation=$1', correction.operation_id)
            assert json.loads(retained) == original
            assert await tx.fetchval('SELECT delivered FROM l17_outbox WHERE operation=$1', correction.operation_id) == 1
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_claim_handoff_and_expiring_correction(database_url, monkeypatch):
    from httpx import Response
    from service_app import sources

    module = next(item for item in discover(MODULES) if item.id == 'L17.brand-assessment')
    store_type = module.load('postgres.py:Store')
    database = module.load('database.py:Database')
    rejected = module.load('postgres.py:Rejected')
    original, target, org, subject, watch = (str(UUID(int=i)) for i in range(1, 6))
    now = datetime.now(timezone.utc)
    deadline = now + timedelta(seconds=1)

    class Clock(datetime):
        @classmethod
        def now(cls, tz):
            return now

    monkeypatch.setattr(sys.modules[store_type.__module__], 'datetime', Clock)
    dimensions = module.load('postgres.py:CORRECTION_DIMENSIONS')
    catalog_request = json.loads((Path(request_contract.__file__).with_name('fixtures')
                                  / 'request.v2.json').read_text())['request']
    configuration = catalog_request['configuration']
    catalog_request.update(id=subject, brand_id=org, revision=2)
    configuration['brand_id'] = org
    facts = dict(active=True, technical=True, official_brand=True, organization_id=org,
                 actor_id=original, subject_id=subject, brand_id=org, approver_id='test-approver',
                 quality_reviewer_id='test-reviewer', request_state='submitted',
                 base_id=configuration['base_model'], caliber_id=configuration['caliber'],
                 buyer_id=catalog_request['buyer_id'], request_revision=1, watch_id=watch, watch_revision=1,
                 capability_revision=1, assignment_revision=4, valid_until=deadline.isoformat(),
                 option_snapshots=[dict(dimension=dimension, option_id=configuration['selections'][key]['option_id'],
                                        option_revision=configuration['selections'][key]['option_revision'])
                                   for dimension, key in dimensions.items()])
    eligible = False

    async def resolve(actor, *_):
        if actor != original:
            raise ConnectionError('test-not-source-assignee')
        return facts

    async def replacement(actor, organization, request, source_assignee, revision):
        assert (actor, organization, request, source_assignee, revision) == (
            target, org, subject, original, 4)
        if not eligible:
            raise ConnectionError('test-ineligible')
        return {**facts, 'actor_id': target}

    async def followup(*_):
        nonlocal now
        now = deadline
        return 'test-followup'

    pool = await create_pool(database_url)

    @asynccontextmanager
    async def store_for():
        async with unit_of_work(pool) as tx:
            yield store_type(database(tx), resolve, followup, replacement)

    claim = Command(schema_version='brand-assessment.v1', operation_id='test-claim',
                    subject_id=subject, watch_id=watch, actor_id=original, organization_id=org,
                    expected_revision=0, request_revision=1, assignment_revision=0,
                    capability_revision=1, kind='claim')
    handoff = claim.model_copy(update=dict(operation_id='test-handoff', kind='reassign',
        replacement_id=target, expected_revision=1, assignment_revision=1,
        reason='Private handoff note', parts=['Private part'], limitations='Private limitation',
        technical_summary='Private findings', lead_time_basis='Private lead time'))
    try:
        async with store_for() as store:
            await store.command(claim)
        with pytest.raises(ConnectionError, match='test-ineligible'):
            async with store_for() as store:
                await store.command(handoff)
        eligible = True
        async with store_for() as store:
            receipt = await store.command(handoff)
            assert receipt['claimant'] == target and receipt['assignment_revision'] == 2
            assert await store.command(handoff) == receipt
            assert await store.lookup(original, org, subject, handoff.operation_id) == receipt
            replacement_claim = await store.read(target, org, subject)
            assert replacement_claim['claimant'] == target
            assert replacement_claim['state'] == 'claimed'
            assert replacement_claim['revision'] == receipt['revision']
            assert replacement_claim['assignment_revision'] == receipt['assignment_revision']
            private_fields = {'reason', 'parts', 'limitations', 'technical_summary', 'lead_time_basis'}
            assert private_fields <= receipt.keys()
            assert private_fields.isdisjoint(replacement_claim)
            assert 'operation_id' not in replacement_claim
            with pytest.raises(rejected, match='denied'):
                await store.lookup(target, org, subject, handoff.operation_id)
            with pytest.raises(rejected, match='denied'):
                await store.read(original, org, subject)
        assess = claim.model_copy(update=dict(operation_id='test-assess', actor_id=target,
            expected_revision=2, assignment_revision=2, kind='assess', feasibility='manual',
            limitations='Inspection required', lead_time_basis='Awaiting part availability'))
        async with store_for() as store:
            assert (await store.command(assess))['assessor_id'] == target
        correction = assess.model_copy(update=dict(operation_id='test-correction',
            expected_revision=3, kind='correct', reason='Revise finish'))
        with pytest.raises(rejected, match='stale'):
            async with store_for() as store:
                await store.command(correction)
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT count(*) FROM l17_outbox') == 0
            assert await tx.fetchval('SELECT count(*) FROM l17_receipts') == 3
            assert await tx.fetchval('SELECT count(*) FROM l17_history') == 3
            assert await tx.fetchval("SELECT body::jsonb->>'state' FROM l17_records") == 'assessed'

        facts['valid_until'] = (now + timedelta(minutes=5)).isoformat()
        async with store_for() as store:
            accepted = await store.command(correction)

        delivers = module.load('transport.py:deliver_correction')
        transport = sys.modules[delivers.__module__]
        monkeypatch.setattr(transport, 'store_for', lambda _: store_for())
        monkeypatch.setattr(transport.Provider, 'resolve', lambda self, *args: resolve(*args))
        monkeypatch.setattr(sys.modules[module.load('recovery.py:recover').__module__], 'datetime', Clock)
        monkeypatch.setattr(sources, 'service_headers', lambda *_: {'Authorization': 'Bearer test-service'})
        deliveries = []

        class Catalog:
            async def request(self, method, path, *, json, headers):
                deliveries.append((method, path, json, headers))
                assert headers['Idempotency-Key'] == correction.operation_id
                assert json['expected_revision'] == 1
                facts['request_revision'] = 2
                if len(deliveries) == 1:
                    raise ConnectionError('test-lost-acknowledgement')
                return Response(200, json=dict(id=str(UUID(int=50)), status='succeeded',
                                               resource_id=subject, request=catalog_request))

        monkeypatch.setattr(sources, 'client', lambda *_: Catalog())
        request = SimpleNamespace(headers={'Authorization': 'Bearer test-replacement'})
        principal = SimpleNamespace(actor=SimpleNamespace(subject_id=target, organization_id=org))
        assert (await delivers(request, principal, subject, correction.operation_id))['state'] == 'correction_pending'
        now += timedelta(seconds=31)
        completed = await delivers(request, principal, subject, correction.operation_id)
        assert completed['state'] == 'correction'
        assert completed['operation_id'] == correction.operation_id
        assert deliveries == [deliveries[0]] * 2
        assert await delivers(request, principal, subject, correction.operation_id) == completed
        assert len(deliveries) == 2
        async with store_for() as store:
            assert await store.lookup(target, org, subject, correction.operation_id) == accepted
            assert (await store.command(correction))['operation_id'] == correction.operation_id
            with pytest.raises(ConnectionError, match='test-not-source-assignee'):
                await store.read(target, org, subject)
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT delivered FROM l17_outbox WHERE operation=$1',
                                     correction.operation_id) == 1
    finally:
        await pool.close()
