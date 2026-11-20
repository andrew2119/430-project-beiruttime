"""Current paid job authority and durable incident holds."""
import asyncio
import json
from uuid import UUID

from pydantic import BaseModel, ConfigDict, StrictBool

from bt_contracts.service.authorized_work.v1 import Authority
from bt_contracts.service.case_lines.v1 import accepted_payable
from bt_runtime.app.db import unit_of_work
from .store import Rejected
from service_app.received_case import retained_scope_submission
from service_app.sources import (
    accepted_payment_matches, accepted_work_lines, assigned_custody, current_order_facts, official_business, paid_order,
    prerequisite,
)


class ReceiptAccess(BaseModel):
    model_config = ConfigDict(extra='forbid')

    job_id: UUID
    actor_id: UUID
    organization_id: UUID
    watch_id: UUID | None
    allowed: StrictBool


class Provider:
    def __init__(self, request):
        self.request = request
        self.repair_scope = None

    async def scoped(self, subject, actor, organization, now, *, progress=False):
        raw = await prerequisite(self.request, 'work_authority', subject, actor, organization, now)
        try:
            order_id = UUID(raw['order_id'])
            authority = Authority.model_validate({key: raw[key] for key in Authority.model_fields})
        except (KeyError, AttributeError, TypeError, ValueError):
            raise ConnectionError('source_unavailable') from None
        if (authority.subject_id, authority.actor_id, authority.organization_id) != (
                subject, actor, organization):
            raise ConnectionError('scope_unavailable')
        if progress and authority.state == 'authorized' and authority.valid_until > now:
            try:
                reviewer = UUID(raw['quality_reviewer_id'])
            except (KeyError, AttributeError, TypeError, ValueError):
                raise ConnectionError('performer_assignment_unavailable') from None
            if raw.get('performer_assigned') is not True or reviewer == actor:
                raise ConnectionError('performer_assignment_unavailable')
        capability = raw.get('capability')
        if capability not in ('servicing', 'customization'):
            raise ConnectionError('capability_unavailable')
        if authority.state != 'denied' and authority.valid_until > now:
            assigned_custody(raw, order_id, organization, now)
        return authority, order_id, capability, raw

    async def incident_scope(self, subject, actor, organization, now):
        authority, _, capability, _ = await self.scoped(subject, actor, organization, now)
        if authority.state != 'denied' and authority.valid_until > now:
            await official_business(self.request, organization, capability)
        return authority

    async def progress_context(self, subject, actor, organization, now):
        return await self.context(subject, actor, organization, now, progress=True)

    async def context(self, subject, actor, organization, now, *, progress=False):
        authority, order_id, capability, job = await self.scoped(
            subject, actor, organization, now, progress=progress)
        if authority.state == 'denied' or authority.valid_until <= now:
            return authority
        (commitment, financial), paid, _ = await asyncio.gather(
            current_order_facts(self.request, order_id),
            paid_order(self.request, order_id),
            official_business(self.request, organization, capability),
        )
        expected_kind = 'service_job' if capability == 'servicing' else 'customization_job'
        if (not commitment.current or paid.is_demo or paid.currency != 'USD'
                or paid.buyer_id != commitment.buyer_id
                or (paid.order_id, paid.organization_id, paid.watch_id, paid.quote_id,
                    paid.quote_revision, paid.order_kind, paid.revision) != (
                    order_id, organization, authority.watch_id, authority.quote_id,
                    authority.quote_revision, expected_kind, commitment.order_revision)
                or (commitment.order_id, commitment.organization_id, commitment.watch_id,
                    commitment.quote_id, commitment.quote_revision, financial.order_id) != (
                    order_id, organization, authority.watch_id, authority.quote_id,
                    authority.quote_revision, order_id)):
            raise ConnectionError('scope_unavailable')
        if authority.state == 'authorized':
            if (not paid.paid or paid.state != 'paid_held' or commitment.state != 'paid_held'
                    or financial.state != 'paid_held'
                    or financial.movement_status != 'none' or financial.reserved_minor):
                raise ConnectionError('payment_unavailable')
            repair_scope = await self.verify_authorized_scope(
                authority, paid, capability, job.get('job_operation_id'), job.get('job_receipt'),
                job.get('accepted_quote'))
            if progress:
                self.repair_scope = repair_scope
        return authority

    async def verify_authorized_scope(self, authority, paid, capability, operation, receipt, quote):
        if not isinstance(operation, str) or not 1 <= len(operation) <= 100 or receipt is None:
            raise ConnectionError('job_receipt_unavailable')
        repair = capability == 'servicing'
        if not isinstance(quote, dict):
            raise ConnectionError('quote_scope_unavailable')
        binding = authority.model_dump(mode='json')
        expected = {
            'schema_version': 'orders.brand-jobs.v1', 'operation_id': operation,
            'state': 'authorized', 'kind': 'repair' if repair else 'customization',
            'job_id': binding['subject_id'], 'subject_id': str(paid.buyer_id),
            'watch_id': binding['watch_id'],
            'organization_id': binding['organization_id'], 'quote_id': binding['quote_id'],
            'expected_revision': authority.scope_revision, 'revision': authority.scope_revision,
            'quote_revision': authority.quote_revision, 'policy_revision': authority.policy_revision,
            'permitted_start_state': 'requires_current_start_check',
        }
        if not matches(receipt, expected):
            raise ConnectionError('job_scope_unavailable')
        # The paid-job acknowledgement records the original assignee. Current
        # performer permission and its revision come from the job authority read.
        try:
            UUID(receipt['assignee_id'])
        except (KeyError, TypeError, AttributeError, ValueError):
            raise ConnectionError('job_scope_unavailable') from None
        if repair and not isinstance(quote.get('assessment_id'), str):
            raise ConnectionError('quote_scope_unavailable')
        quote_binding = {
            'id': binding['quote_id'], 'organization_id': binding['organization_id'],
            'buyer_id': str(paid.buyer_id), 'revision': authority.quote_revision,
            'source_revision': authority.source_revision, 'currency': 'USD', 'state': 'accepted',
        }
        decision = quote.get('decision')
        if (not matches(quote, quote_binding)
                or not matches(quote.get('policy'), {'revision': authority.policy_revision})
                or not matches(decision, {'actor_id': str(paid.buyer_id), 'state': 'accepted'})):
            raise ConnectionError('quote_scope_unavailable')
        selected = decision.get('selected_line_ids')
        if (not isinstance(selected, list) or any(not isinstance(line, str) for line in selected)
                or len(selected) != len(set(selected))
                or set(selected) != set(binding['accepted_line_ids'])
                or not accepted_work_lines(quote, selected, authority.required_line_ids)):
            raise ConnectionError('quote_scope_unavailable')
        if repair:
            return await self.verify_repair_acceptance(authority, paid, receipt, quote, selected)
        if not accepted_payment_matches(quote, paid.total_minor):
            raise ConnectionError('payment_unavailable')

    async def verify_repair_acceptance(self, authority, paid, receipt, quote, selected):
        try:
            operation = UUID(receipt['service_acceptance_id'])
            case = UUID(quote['source_id'])
        except (KeyError, TypeError, AttributeError, ValueError):
            raise ConnectionError('case_scope_unavailable') from None
        async with unit_of_work(self.request.app.state.pool) as tx:
            row = await tx.fetchrow("""
                SELECT s.body AS scope, d.body AS diagnosis FROM service_case_scopes s
                JOIN service_case_scope_operations o ON o.operation_id=$1 AND o.actor_id=s.buyer_id
                    AND o.receipt @> jsonb_build_object(
                        'operation_id', o.operation_id, 'state', 'accepted', 'revision', s.revision)
                    AND o.receipt @> (o.command - 'request_revision')
                    AND o.receipt->'request_revision' = s.body->'request_revision'
                    AND s.body @> o.receipt
                    AND s.body @> o.command
                JOIN service_diagnoses d ON d.case_id=s.case_id AND d.request_id=s.request_id
                    AND d.organization_id=s.organization_id
                    AND s.body->>'assessment_id'=d.assessment_id::text
                    AND s.body->'assessment_revision'=to_jsonb(d.revision)
                JOIN service_diagnosis_operations a
                    ON a.operation_id::text=d.body->>'operation_id' AND a.receipt=d.body
                    AND a.receipt @> a.command
                    AND a.organization_id=d.organization_id AND a.actor_id::text=d.body->>'actor_id'
                WHERE s.case_id=$2 AND s.organization_id=$3 AND s.buyer_id=$4
                    AND s.revision=$5 AND s.body->>'operation_id'=o.operation_id::text
                """, operation, case, authority.organization_id, paid.buyer_id, authority.scope_revision)
            if not row:
                raise ConnectionError('case_scope_unavailable')
            raw = row['scope']
            accepted = json.loads(raw) if isinstance(raw, str) else raw
            if (not matches(receipt, {'service_total_minor': paid.total_minor})
                    or receipt.get('service_order_id') not in (None, str(paid.order_id))
                    or not matches(accepted, {
                        'state': 'accepted', 'watch_id': str(authority.watch_id),
                        'quote_id': str(authority.quote_id), 'quote_revision': authority.quote_revision,
                        'policy_revision': authority.policy_revision,
                        'assessment_id': quote.get('assessment_id'),
                        'assessment_revision': authority.source_revision,
                        'accepted_line_ids': selected,
                    })):
                raise ConnectionError('case_scope_unavailable')
            try:
                payable = accepted_payable(quote, accepted['total_minor'])
            except (KeyError, TypeError, ValueError):
                raise ConnectionError('case_scope_unavailable') from None
            if (payable != paid.total_minor
                    or ('payable_minor' in accepted and not matches(accepted, {'payable_minor': payable}))):
                raise ConnectionError('case_scope_unavailable')
            raw_diagnosis = row['diagnosis']
            diagnosis = json.loads(raw_diagnosis) if isinstance(raw_diagnosis, str) else raw_diagnosis
            intake = await tx.fetchrow('SELECT * FROM technical_intakes WHERE id=$1 FOR SHARE', case)
            if not intake or not matches(diagnosis, {
                    'case_id': str(case), 'watch_id': str(authority.watch_id),
                    'buyer_id': str(paid.buyer_id), 'organization_id': str(authority.organization_id),
                    'status': 'diagnosed', 'currency': 'USD',
                    'intake_revision': intake['revision'], 'order_id': str(intake['order_id']),
                    'receipt_id': str(intake['custody_receipt_id']), 'receipt_revision': intake['custody_revision'],
                }) or intake['state'] != 'received' or intake['organization_id'] != authority.organization_id:
                raise ConnectionError('case_scope_unavailable')
            try:
                UUID(diagnosis['fee_quote_id'])
                fee_revision = diagnosis['fee_quote_revision']
                if type(fee_revision) is not int or fee_revision < 1:
                    raise ValueError('invalid_fee_revision')
                private = decoded(intake['private_record'])
                if not matches(private, {'diagnostic_opening_permission': True,
                                         'fee_acknowledged': True, 'no_polish_acknowledged': True,
                                         'currency': 'USD'}):
                    raise ValueError('invalid_intake')
            except (KeyError, TypeError, ValueError):
                raise ConnectionError('case_scope_unavailable') from None
            if not await retained_scope_submission(tx, case):
                raise ConnectionError('case_scope_unavailable')
        return case, UUID(quote['assessment_id']), operation, intake

    async def fence_repair_scope(self, tx, command):
        if self.repair_scope is None:
            return
        case, assessment, acceptance, intake = self.repair_scope
        # Match the acceptance writer's lock order. Keep the diagnosis, intake,
        # and scope locked until the work receipt and outbox commit.
        diagnosis = await tx.fetchval(
            '''SELECT revision FROM service_diagnoses
               WHERE case_id=$1 AND organization_id=$2 AND assessment_id=$3
                 AND revision=$4 FOR SHARE''',
            case, command.organization_id, assessment, command.source_revision)
        received = await tx.fetchval(
            """SELECT revision FROM technical_intakes
               WHERE id=$1 AND organization_id=$2 AND order_id=$3 AND state='received'
                 AND revision=$4 AND custody_receipt_id=$5 AND custody_revision=$6
                 AND received_at=$7 AND private_record=$8::jsonb FOR SHARE""",
            case, command.organization_id, intake['order_id'], intake['revision'],
            intake['custody_receipt_id'], intake['custody_revision'], intake['received_at'],
            json.dumps(decoded(intake['private_record'])))
        scope = await tx.fetchval(
            '''SELECT revision FROM service_case_scopes
               WHERE case_id=$1 AND organization_id=$2 AND revision=$3
                 AND body->>'operation_id'=$4 FOR SHARE''',
            case, command.organization_id, command.scope_revision, str(acceptance))
        if (diagnosis is None or received is None or scope is None
                or not await retained_scope_submission(tx, case)):
            raise Rejected('stale')

    async def authorize(self, command, actor, organization, now):
        self.repair_scope = None
        return await self.context(command.subject_id, actor, organization, now,
                                  progress=command.kind == 'progress')

    async def read_assignment(self, subject, actor, organization, watch):
        try:
            facts = ReceiptAccess.model_validate(await prerequisite(
                self.request, 'work_receipt_access', subject, actor, organization, watch))
        except ValueError:
            raise ConnectionError('source_unavailable') from None
        if facts.allowed and (facts.job_id, facts.actor_id, facts.organization_id) == (
                subject, actor, organization):
            if facts.watch_id is None:
                raise ConnectionError('source_unavailable')
            return facts.watch_id
        return None

    async def receipt_access(self, subject, actor, organization, watch):
        return await self.read_assignment(subject, actor, organization, watch) == watch

    async def history_watch(self, subject, actor, organization):
        return await self.read_assignment(subject, actor, organization, None)

    async def hold_receipt(self, operation_id):
        return await prerequisite(self.request, 'work_hold_receipt', operation_id)

    async def hold(self, command):
        return await prerequisite(self.request, 'work_hold', command)


def decoded(value):
    return json.loads(value) if isinstance(value, str) else value


def matches(actual, expected):
    return isinstance(actual, dict) and all(
        key in actual and type(actual[key]) is type(value) and actual[key] == value
        for key, value in expected.items()
    )
