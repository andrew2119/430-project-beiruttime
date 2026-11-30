"""Private service-work authority and durable Orders hold receipts."""

import asyncio
import hashlib
import json
from datetime import datetime
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from uuid import UUID

from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse

from service_app.orders_dependencies import service
from service_app.orders_kernel import audit, decoded, dispute_held, lock_order, lock_watch
from service_app.request_body import command_body
from service_app.service_work import active_hold, intake_binding_for_receipt, intake_projection, job_intake

router = APIRouter()


def error(code, status):
    return PublicError(code, 'Current service job authority is required.', status=status)


def private(value):
    return JSONResponse(value, headers={'Cache-Control': 'no-store'})


async def load_job(tx, job_id, organization_id):
    job = await tx.fetchrow(
        '''SELECT j.*,o.receipt FROM l21_brand_jobs j
           JOIN l21_brand_job_operations o ON o.job_id=j.id AND o.operation_id=j.binding->>'operation_id'
           WHERE j.id=$1 AND j.binding->>'organization_id'=$2''', job_id, str(organization_id),
    )
    if job is None:
        raise error('job_unknown', 404)
    order = await lock_order(tx, job['order_id'])
    if order['organization_id'] != organization_id or order['order_kind'] not in ('customization_job', 'service_job'):
        raise error('job_unknown', 404)
    allocation = decoded(await tx.fetchval('SELECT binding FROM l13_job_bindings WHERE order_id=$1', order['id']))
    receipt = decoded(job['receipt'])
    if (allocation is None or receipt['state'] != 'authorized' or receipt['job_id'] != str(job_id)
            or (job['watch_id'], job['quote_id']) != (order['watch_id'], order['quote_id'])):
        raise ConnectionError('job_binding_unavailable')
    return order, job, allocation, receipt


async def actor_authority(request, tx, purpose, actor_id, order, job, allocation, receipt, **options):
    source = getattr(request.app.state, 'service_job_authority', None)
    if source is None:
        raise ConnectionError('service_job_authority_unavailable')
    binding = {'purpose': purpose, 'job_id': job['id'], 'actor_id': actor_id,
               'organization_id': order['organization_id'], 'order_id': order['id'],
               'watch_id': order['watch_id'], 'quote_id': order['quote_id'],
               'quote_revision': job['quote_revision'], 'policy_revision': allocation['policy_revision'],
               'allocation': allocation, 'job_receipt': receipt, **options}
    return await source.read('service_job_actor_authority', dict, tx, binding, binding=binding)


def reviewer(proof, booking, now):
    roles = ('quality_reviewer_id', 'assessor_id', 'approver_id')
    flags = ('permitted', 'qualified', 'assessor_qualified', 'approver_qualified')
    try:
        identifiers = {key: UUID(proof[key]) for key in roles}
        performer_ids = proof['performer_ids']
        if not isinstance(performer_ids, list) or len(performer_ids) > 1000:
            raise ValueError('invalid_performers')
        performers = {UUID(item) for item in performer_ids}
        checked, until = (datetime.fromisoformat(proof[key]) for key in ('checked_at', 'valid_until'))
        if (any(identifiers[key] == UUID(int=0) for key in roles) or not checked <= now < until
                or type(proof['assignment_revision']) is not int or proof['assignment_revision'] < 1
                or proof['seller_type'] not in ('brand', 'dealer')):
            raise ValueError('invalid_assignment')
    except (KeyError, TypeError, ValueError, AttributeError):
        raise ConnectionError('quality_assignment_unavailable') from None
    if (len(set(identifiers.values())) != 3 or identifiers['quality_reviewer_id'] != booking
            or booking in performers or not all(proof.get(flag) is True for flag in flags)):
        raise PermissionError('quality_assignment_denied')
    return {key: proof[key] for key in (*roles, *flags, 'performer_ids', 'checked_at', 'valid_until',
                                        'assignment_revision', 'seller_type')}


def accepted_quote(proof, allocation, order):
    try:
        quote = proof['accepted_quote']
        decision = quote['decision']
        selected = allocation['accepted_line_ids']
        fee = quote['assessment_fee_minor']
        assessment_accepted = decision['accepted_fee_lines']['assessment']
        lines = quote['lines']
        quoted = {str(UUID(line['id'])): line['mandatory'] for line in lines}
        if (type(fee) is not int or not 0 <= fee < order['total_minor'] or type(assessment_accepted) is not bool
                or (fee and not assessment_accepted) or type(decision['amounts']['assessment_fee_minor']) is not int
                or decision['amounts']['assessment_fee_minor'] != fee
                or not 1 <= len(lines) <= 40 or len(quoted) != len(lines)
                or any(type(flag) is not bool for flag in quoted.values())
                or not {i for i, required in quoted.items() if required} <= set(selected) <= quoted.keys()
                or decision['selected_line_ids'] != selected
                or (quote['id'], quote['revision'], quote['organization_id'], quote['buyer_id'],
                    quote['policy']['revision'], quote['currency'], quote['state'], decision['actor_id'], decision['state'],
                    decision['amounts']['payable_minor'], quote['assessment_id']) != (
                    allocation['quote_id'], allocation['quote_revision'], str(order['organization_id']), str(order['buyer_id']),
                    allocation['policy_revision'], 'USD', 'accepted', str(order['buyer_id']), 'accepted',
                    order['total_minor'], allocation['assessment_id'])
                or type(quote['source_revision']) is not int or quote['source_revision'] < 1):
            raise ValueError('invalid_acceptance')
        # Return only the private contract projection, not assessment notes or evidence.
        return {key: quote[key] for key in ('id', 'revision', 'organization_id', 'buyer_id', 'currency', 'state',
                                            'source_id', 'source_revision', 'assessment_id', 'assessment_fee_minor')} | {
            'policy': {'revision': allocation['policy_revision']},
            'lines': [{'id': key, 'mandatory': flag} for key, flag in quoted.items()],
            'decision': {'actor_id': decision['actor_id'], 'state': 'accepted', 'selected_line_ids': selected,
                         'accepted_fee_lines': {'assessment': assessment_accepted},
                         'amounts': {'payable_minor': order['total_minor'], 'assessment_fee_minor': fee}},
        }
    except (KeyError, TypeError, ValueError, AttributeError):
        raise ConnectionError('job_acceptance_unavailable') from None


async def read(request, purpose, job_id, actor_id, organization_id, watch_id=None):
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order, job, allocation, receipt = await load_job(tx, job_id, organization_id)
            scope = {'job_id': str(job_id), 'actor_id': str(actor_id), 'organization_id': str(organization_id)}
            if purpose == 'receipt_access' and watch_id is not None and watch_id != job['watch_id']:
                return scope | {'allowed': False, 'watch_id': None}
            proof = await actor_authority(request, tx, purpose, actor_id, order, job, allocation, receipt)
            if purpose == 'receipt_access':
                allowed = proof.get('allowed') is True
                return scope | {'allowed': allowed, 'watch_id': str(job['watch_id']) if allowed else None}

            now = await tx.fetchval('SELECT clock_timestamp()')
            revision = proof.get('scope_revision')
            if type(revision) is not int or revision != receipt['expected_revision']:
                raise ConnectionError('job_scope_unavailable')
            scope |= {'watch_id': str(job['watch_id']), 'quote_id': str(job['quote_id']),
                      'assignment_revision': proof.get('assignment_revision'), 'scope_revision': revision,
                      'quote_revision': job['quote_revision'], 'policy_revision': allocation['policy_revision']}
            if purpose in ('reviewer', 'quality'):
                scope |= reviewer(proof, actor_id, now)
                responsible = await tx.fetchval(
                    'SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE', order['id'],
                )
                if responsible is None or proof.get('responsible_operator_id') != str(responsible):
                    raise ConnectionError('job_recovery_assignment_unavailable')
                scope['responsible_operator_id'] = str(responsible)
                if purpose == 'reviewer':
                    return scope
            if await active_hold(tx, order['id']) or await dispute_held(tx, order['id']):
                raise error('job_held', 409)
            watch = await lock_watch(tx, order['watch_id'])
            if (watch['source_id'] != order['id'] or watch['status'] != 'reserved'
                    or order['state'] != 'paid_held' or order['currency'] != 'USD'):
                raise error('job_payment_unavailable', 409)
            paid = await tx.fetchrow(
                '''SELECT a.id,a.updated_at FROM l13_journal_groups g JOIN l13_payment_attempts a ON a.id=g.attempt_id
                   WHERE g.order_id=$1 AND a.state='confirmed' AND g.currency='USD' AND g.total_minor=$2
                     AND NOT EXISTS(SELECT 1 FROM l13_money_operations m WHERE m.order_id=g.order_id
                       AND m.kind IN ('release','refund') AND m.state<>'declined')
                     AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations_active r WHERE r.order_id=g.order_id)''',
                order['id'], order['total_minor'],
            )
            if not paid or str(paid['id']) != receipt.get('payment_operation_id'):
                raise error('job_payment_unavailable', 409)
            handoff = await job_intake(tx, order)
            if (not handoff or handoff.get('job_id') != str(job_id) or handoff['watch_revision'] != watch['revision']
                    or handoff.get('quote_revision') != job['quote_revision']
                    or handoff.get('policy_revision') != allocation['policy_revision']):
                raise error('job_custody_unavailable', 409)
            custody = intake_projection(order, handoff)
            quote = accepted_quote(proof, allocation, order)
            required = allocation['accepted_line_ids']
            shared = scope | {'order_id': str(order['id']), 'source_revision': quote['source_revision'],
                              'custody_receipt_id': custody['id'], 'custody_revision': custody['revision'],
                              'custody_receipt': custody, 'required_line_ids': required, 'accepted_quote': quote,
                              'custody_current': True, 'commitment_current': True}
            if purpose == 'quality':
                tests = proof.get('required_tests')
                if (not isinstance(tests, dict) or set(tests) != set(required)
                        or any(not isinstance(keys, list) or not 1 <= len(keys) <= 30
                               or any(not isinstance(k, str) or not k.strip() or len(k) > 120 for k in keys)
                               for keys in tests.values())):
                    raise ConnectionError('quality_test_plan_unavailable')
                return shared | {'work_state': 'authorized', 'accepted_current': True, 'incident_open': False,
                                 'payment_held': True, 'required_tests': tests}
            until = proof.get('valid_until')
            responsible = proof.get('responsible_actor_id')
            try:
                if (proof.get('performer_assigned') is not True
                        or type(scope['assignment_revision']) is not int or scope['assignment_revision'] < 1
                        or now >= datetime.fromisoformat(until)):
                    raise PermissionError('work_assignment_denied')
                UUID(responsible)
            except (TypeError, ValueError, AttributeError):
                raise ConnectionError('work_assignment_unavailable') from None
            result = shared | {'subject_id': str(job_id), 'state': 'authorized', 'payment_state': 'paid_held',
                               'accepted_line_ids': required, 'responsible_actor_id': responsible,
                               'valid_until': until, 'performer_assigned': True, 'capability': (
                                   'servicing' if order['order_kind'] == 'service_job' else 'customization'),
                               'job_operation_id': receipt['operation_id'], 'job_receipt': receipt,
                               'quality_reviewer_id': str(UUID(proof['quality_reviewer_id']))}
            admission = {key: result[key] for key in ('watch_id','organization_id','source_revision','quote_id',
                         'quote_revision','policy_revision','scope_revision','assignment_revision','custody_receipt_id')}
            await tx.execute('''INSERT INTO l24_service_work_admissions(job_id,actor_id,valid_until,binding)
                VALUES($1,$2,$3,$4::jsonb) ON CONFLICT (job_id,actor_id)
                DO UPDATE SET valid_until=excluded.valid_until,binding=excluded.binding''',
                job_id, actor_id, datetime.fromisoformat(until), json.dumps(admission))
            return result
    except PermissionError:
        raise error('job_scope_denied', 403) from None
    except (TimeoutError, ConnectionError, KeyError, ValueError):
        raise error('service_job_unavailable', 503) from None


@router.get('/internal/v1/service-work-receipt-access')
async def work_access(request: Request, job_id: UUID, actor_id: UUID, organization_id: UUID, watch_id: UUID | None = None):
    service(request, 'service-operations')
    return private(await read(request, 'receipt_access', job_id, actor_id, organization_id, watch_id))


@router.get('/internal/v1/service-work-authority')
async def work(request: Request, job_id: UUID, actor_id: UUID, organization_id: UUID):
    service(request, 'service-operations')
    value = await read(request, 'work', job_id, actor_id, organization_id)
    # Work DTO identifies the job through subject_id rather than a duplicate field.
    value.pop('job_id')
    return private(value)


@router.get('/internal/v1/service-quality-reviewer-authority')
async def review(request: Request, job_id: UUID, actor_id: UUID, organization_id: UUID):
    service(request, 'service-operations')
    return private(await read(request, 'reviewer', job_id, actor_id, organization_id))


@router.get('/internal/v1/service-quality-authority')
async def quality(request: Request, job_id: UUID, actor_id: UUID, organization_id: UUID):
    service(request, 'service-operations')
    return private(await read(request, 'quality', job_id, actor_id, organization_id))


async def audited_intake(request, receipt_id, actor, organization_principal):
    """Extend the existing audited receipt URL without introducing a second route."""
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            binding = await intake_binding_for_receipt(tx, receipt_id)
            if binding is None or binding['job_id'] is None:
                raise error('custody_receipt_unknown', 404)
            order_id = binding['order_id']
            order = await lock_order(tx, order_id)
            org = order['organization_id']
            if org is None:
                raise error('custody_receipt_unknown', 404)
            selected = await organization_principal(request, org)
            actor_id = actor.actor.subject_id
            if selected.actor.subject_id != actor_id or selected.actor.organization_id != org:
                raise error('custody_receipt_unknown', 404)
            _, job, allocation, receipt = await load_job(tx, binding['job_id'], org)
            proof = await actor_authority(request, tx, 'receipt_access', actor_id, order, job, allocation, receipt)
            if proof.get('allowed') is not True:
                raise error('custody_receipt_unknown', 404)
            intake = await job_intake(tx, order)
            if intake is None or intake.get('job_id') != str(binding['job_id']):
                raise error('custody_receipt_stale', 409)
            watch = await lock_watch(tx, order['watch_id'])
            value = intake_projection(order, intake)
            if (job['order_id'] != order_id or value['id'] != str(receipt_id)
                    or intake['watch_revision'] != watch['revision']
                    or intake['quote_revision'] != job['quote_revision']
                    or intake['policy_revision'] != allocation['policy_revision']
                    or await active_hold(tx, order_id)):
                raise error('custody_receipt_stale', 409)
            await audit(tx, order_id, 'user:' + str(actor_id), 'custody-receipt-read',
                        'Current authorized job intake read', intake['revision'])
            return private(value)
    except (PermissionError, AccessDenied):
        raise error('custody_receipt_unknown', 404) from None
    except (TimeoutError, ConnectionError, ValueError, KeyError):
        raise error('custody_receipt_unavailable', 503) from None


def work_command_contract():
    try:
        from bt_contracts.service.authorized_work.v1 import Command
        return Command
    except ModuleNotFoundError:
        # In a source checkout use the same published contract as the producer.
        path = Path(__file__).resolve().parents[4] / 'packages/contracts-service/authorized-work/v1.py'
        spec = spec_from_file_location('orders_work_contract', path)
        module = module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.Command


HoldCommand = work_command_contract()


@router.post('/internal/v1/service-work-holds')
async def hold(request: Request, idempotency_key: str = Header(default='')):
    service(request, 'service-operations')
    body = await command_body(request, HoldCommand, limit=49152)
    if body.kind not in ('loss', 'damage', 'declined_return', 'material_change'):
        raise error('invalid_hold_kind', 422)
    if idempotency_key != str(body.operation_id):
        raise error('operation_key_mismatch', 422)
    data = body.model_dump(mode='json')
    digest = hashlib.sha256(json.dumps(data, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    fields = {'actor_id', 'subject_id', 'watch_id', 'organization_id', 'quote_id', 'quote_revision',
              'policy_revision', 'source_revision', 'scope_revision', 'assignment_revision', 'operation_id'}
    binding = {key: data[key] for key in fields}
    try:
        async with asyncio.timeout(2), unit_of_work(
            request.app.state.pool, lock_key='service-work-hold:' + str(body.operation_id),
        ) as tx:
            prior = await tx.fetchrow('SELECT * FROM l24_service_work_holds WHERE operation_id=$1', body.operation_id)
            if prior:
                if prior['request_digest'] != digest:
                    raise error('operation_conflict', 409)
                return private(decoded(prior['receipt']))
            order, job, allocation, receipt = await load_job(tx, body.subject_id, body.organization_id)
            if (job['watch_id'], job['quote_id'], job['quote_revision'], allocation['policy_revision'],
                    receipt['expected_revision']) != (
                    body.watch_id, body.quote_id, body.quote_revision, body.policy_revision, body.scope_revision):
                raise error('stale_revision', 409)
            proof = await actor_authority(request, tx, 'hold', body.actor_id, order, job, allocation, receipt,
                                          hold=data)
            if proof.get('allowed') is not True:
                raise error('job_scope_denied', 403)
            if await tx.fetchval(
                '''SELECT EXISTS(SELECT 1 FROM l13_money_operations
                   WHERE order_id=$1 AND kind='release' AND state='confirmed')''', order['id'],
            ):
                raise error('release_already_confirmed', 409)
            revision = await tx.fetchval(
                'SELECT COALESCE(max(hold_revision),0)+1 FROM l24_service_work_holds WHERE order_id=$1', order['id'],
            )
            result = binding | {'state': 'held', 'hold_revision': revision, 'work_held': True,
                                'handover_held': True, 'payout_held': True, 'invalidates_quality': True}
            await tx.execute('''INSERT INTO l24_service_work_holds(operation_id,order_id,request_digest,hold_revision,receipt,hold_kind)
                                VALUES($1,$2,$3,$4,$5::jsonb,$6)''',
                             body.operation_id, order['id'], digest, revision, json.dumps(result), body.kind)
            await tx.execute('UPDATE l08_orders SET financial_revision=financial_revision+1 WHERE id=$1', order['id'])
            return private(result)
    except PermissionError:
        raise error('job_scope_denied', 403) from None
    except (TimeoutError, ConnectionError):
        raise error('work_hold_unavailable', 503) from None


@router.get('/internal/v1/service-work-holds/operations/{operation_id}')
async def hold_receipt(operation_id: UUID, request: Request):
    service(request, 'service-operations')
    try:
        async with asyncio.timeout(2):
            result = await request.app.state.pool.fetchval(
                'SELECT receipt FROM l24_service_work_holds WHERE operation_id=$1', operation_id,
            )
    except (TimeoutError, ConnectionError):
        raise error('work_hold_unavailable', 503) from None
    if result is None:
        raise error('operation_unknown', 404)
    return private(decoded(result))
