"""Fresh authenticated source reads; missing producers leave quality pending."""
import asyncio
from datetime import datetime, timezone
from uuid import UUID

from fastapi import HTTPException
from pydantic import AwareDatetime, TypeAdapter
from .core import contract, Refused


from service_app.sources import (
    accepted_payment_matches, assigned_custody, current_order_facts, paid_order, prerequisite, quality_quote_matches,
    verified_custody,
)


timestamp = TypeAdapter(AwareDatetime)


def identifier(value):
    return value if isinstance(value, UUID) else UUID(value)


async def job_authority(request, actor, body, *, historical=False):
    job = await prerequisite(request, 'quality_job_authority', body.job_id,
                             actor.actor.subject_id, body.organization_id)
    check_job_scope(job, body, historical=historical)
    return job


async def reviewer_authority(request, actor, body, *, historical=False):
    """Resolve review permission without reading job readiness or custody."""
    assignment = await prerequisite(request, 'quality_reviewer_authority', body.job_id,
                                    actor.actor.subject_id, body.organization_id)
    return check_job_scope(assignment, body, historical=historical)


def check_job_scope(job, body, *, historical=False):
    """Verify independent review assignment even when downstream reads time out."""
    try:
        reviewer = identifier(job['quality_reviewer_id'])
        independent = {reviewer, identifier(job['assessor_id']), identifier(job['approver_id'])}
        matching_scope = all(identifier(job[key]) == getattr(body, key)
                             for key in ('job_id', 'organization_id', 'actor_id'))
        matching_subject = all(identifier(job[key]) == getattr(body, key)
                               for key in (('watch_id',) if historical else ('watch_id', 'quote_id')))
        matching_revisions = historical or all(type(job[key]) is int and job[key] == getattr(body, key) for key in
                                 ('assignment_revision', 'scope_revision', 'quote_revision', 'policy_revision'))
        deadline = timestamp.validate_python(job['valid_until'])
        fresh = timestamp.validate_python(job['checked_at']) <= datetime.now(timezone.utc) < deadline
        permitted = all(job[key] is True for key in
                        ('permitted', 'qualified', 'assessor_qualified', 'approver_qualified'))
        performer_ids = job['performer_ids']
        if not isinstance(performer_ids, (list, tuple, set, frozenset)) or len(performer_ids) > 1000:
            raise ValueError('invalid_performers')
        assigned = reviewer == body.actor_id and reviewer not in {identifier(value) for value in performer_ids}
    except (KeyError, TypeError, ValueError, AttributeError):
        raise ConnectionError('source_unavailable') from None
    if not (permitted and assigned and len(independent) == 3
            and job.get('seller_type') in ('brand', 'dealer') and matching_scope):
        raise Refused('denied')
    if not (matching_subject and matching_revisions and fresh):
        raise Refused('stale_revision')
    return deadline


async def work_evidence(request, job_id, organization_id, job):
    keys = ('watch_id', 'source_revision', 'quote_id', 'quote_revision',
            'policy_revision', 'scope_revision', 'assignment_revision')
    revisions = keys[1:2] + keys[3:]
    if any(type(job[key]) is not int or job[key] < 1 for key in revisions):
        raise ConnectionError('source_unavailable')
    bindings = {key: job[key] for key in keys}
    for key in ('watch_id', 'quote_id'):
        bindings[key] = str(identifier(bindings[key]))
    work = next(module for module in request.app.state.modules if module.id == 'L19.authorized-work')
    return await work.load('postgres.py:review_evidence')(
        request.app.state.pool, job_id, organization_id, bindings)


async def current(request, actor, job_id, organization_id, *, job=None):
    if actor.actor.organization_id != organization_id:
        raise HTTPException(403)
    # The job producer owns accepted scope, payment, commitment and assignments.
    # The work producer owns the actual completed observations and work revision.
    async with asyncio.timeout(1.2):
        if job is None:
            job = await prerequisite(request, 'quality_job_authority', job_id, actor.actor.subject_id, organization_id)
        try:
            if identifier(job['actor_id']) != actor.actor.subject_id:
                raise Refused('denied')
            if job['work_state'] != 'authorized':
                raise Refused('work_not_authorized')
            work = await work_evidence(request, job_id, organization_id, job)
            required_lines = {str(identifier(line)) for line in job['required_line_ids']}
            if work is None or not required_lines <= work['observation_digests'].keys():
                raise Refused('work_paused_or_incomplete')
            order_id = UUID(job['order_id'])
            custody = assigned_custody(job, order_id, organization_id, datetime.now(timezone.utc))
            custody = await verified_custody(request, custody)
            (commitment, financial), paid = await asyncio.gather(
                current_order_facts(request, order_id), paid_order(request, order_id))
            if (paid.order_kind not in ('service_job', 'customization_job') or paid.is_demo
                    or paid.currency != 'USD'
                    or (paid.order_id, paid.buyer_id, paid.watch_id, paid.organization_id,
                        paid.quote_id, paid.quote_revision, paid.revision) != (
                        order_id, commitment.buyer_id, commitment.watch_id, organization_id,
                        commitment.quote_id, commitment.quote_revision, commitment.order_revision)):
                raise Refused('stale_revision')
            if (commitment.order_id, commitment.watch_id, commitment.organization_id,
                    commitment.quote_id, commitment.quote_revision, financial.order_id) != (
                    order_id, UUID(job['watch_id']), organization_id, UUID(job['quote_id']),
                    job['quote_revision'], order_id):
                raise Refused('stale_revision')
            facts = {key: job[key] for key in contract.Current.model_fields
                     if key not in ('work_revision', 'completed_line_ids', 'observation_digests',
                                    'custody_current', 'custody_order_id', 'custody_received_at', 'performer_ids', 'repair_scope')}
            facts.update(work_revision=work['revision'],
                         completed_line_ids=work['completed_line_ids'],
                         observation_digests=work['observation_digests'], custody_current=True,
                         custody_receipt_id=custody.id, custody_revision=custody.revision,
                         custody_order_id=custody.order_id, custody_received_at=custody.received_at,
                         commitment_current=job['commitment_current'] is True and commitment.current,
                         payment_held=job['payment_held'] is True and commitment.state == 'paid_held'
                         and paid.paid and paid.state == 'paid_held'
                         and financial.state == 'paid_held' and financial.movement_status == 'none'
                         and financial.reserved_minor == 0,
                         performer_ids=set(job['performer_ids']) | set(work['performer_ids']))
            if (not quality_quote_matches(job)
                    or UUID(job['accepted_quote']['buyer_id']) != commitment.buyer_id
                    or not accepted_payment_matches(job['accepted_quote'], paid.total_minor)):
                raise Refused('accepted_scope_mismatch')
            if paid.order_kind == 'service_job':
                facts['repair_scope'] = repair_binding(job, paid.buyer_id)
            value = contract.Current.model_validate(facts)
            if value.job_id != job_id or value.organization_id != organization_id:
                raise Refused('denied')
            return value
        except Refused:
            raise
        except (KeyError, ValueError, TypeError):
            raise ConnectionError('source_unavailable') from None


def repair_binding(job, buyer_id):
    quote = job['accepted_quote']
    return contract.RepairScope(case_id=quote['source_id'], assessment_id=quote['assessment_id'],
                                buyer_id=buyer_id)


async def run(app, stop):
    from service_app.sources import close_clients
    await close_clients(app, stop)
