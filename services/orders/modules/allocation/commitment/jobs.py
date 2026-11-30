"""Typed job allocation through the canonical watch and operation locks."""

import asyncio
import json
from uuid import UUID

from bt_contracts.orders.allocation.guarded_v3 import CurrentJobDecision, JobBinding
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.orders_kernel import audit, command, decoded, lock_watch, operation, order_fact
from service_app.exact_quote import retain
from service_app.payment_notices import ensure_payment_notice
from service_app.repair_continuity import record_transition
from service_app.customization_return import acceptance_for, anchor_for, retain as retain_customization_return


PROVIDER_TIMEOUT_SECONDS = 2


class WatchDenial(Exception):
    """Roll back execution authority before retaining the denied receipt."""


async def allocate_job(pool, binding: JobBinding, *, request_id, authority, admit_new=None):
    """Check fenced permission and commit grant redemption with the allocation."""
    async def authorize(tx, recovery=False):
        if authority is None:
            raise PublicError("job_authority_unavailable", "Job authorization is pending. إذن العمل قيد الانتظار.", status=503)
        try:
            async with asyncio.timeout(PROVIDER_TIMEOUT_SECONDS):
                proof = CurrentJobDecision.model_validate(await authority.decision(tx, binding, recovery=recovery))
        except PermissionError:
            raise PublicError("job_permission_denied", "Current job permission is required.", status=403) from None
        except (ValueError, TypeError):
            raise ConnectionError("job_authority_invalid") from None
        if proof.state != "authorized":
            raise PublicError("job_authority_unavailable", "Job authorization is pending or denied. إذن العمل قيد الانتظار أو مرفوض.", status=503 if proof.state == "pending" else 403)
        if proof.binding != binding:
            raise PublicError("stale_revision", "The exact current job is required. يلزم طلب العمل الحالي المطابق.", status=409)
        return proof

    async def apply(tx):
        try:
            async with tx.transaction():
                accepted_return, physical_anchor = None, None
                owned_check = getattr(authority, 'owned_watch_base', None)
                completed_purchase = await owned_check(tx, binding) if owned_check is not None else None
                prior_assessment = getattr(authority, 'repair_predecessor', None)
                assessed = await prior_assessment(tx, binding) if prior_assessment is not None else None
                proof = await authorize(tx)
                watch = await lock_watch(tx, binding.watch_id)
                if watch["revision"] != binding.expected_revision:
                    raise WatchDenial("stale_revision", "Reload the current watch.", "أعد تحميل الساعة الحالية.")
                paid_base = (completed_purchase is not None and watch['status'] == 'reserved'
                             and watch['source_id'] == completed_purchase)
                reserved_check = getattr(authority, 'reserved_base', None)
                reserved_base = (watch['status'] == 'fenced' and reserved_check is not None
                                 and await reserved_check(tx, binding, watch))
                buyer_retained = watch['status'] == 'buyer_owned' and completed_purchase is not None
                if watch["status"] != "available" and not (paid_base or reserved_base or buyer_retained or assessed is not None):
                    raise WatchDenial("watch_committed", "This watch already has an exclusive commitment.",
                                      "هذه الساعة مرتبطة بالتزام حصري بالفعل.")
                if binding.order_kind=='customization_job':
                    try:
                        accepted_return = await acceptance_for(tx,binding,getattr(authority,'transport',None))
                    except PermissionError:
                        raise PublicError('customization_return_terms_changed','The accepted return terms changed.',status=409) from None
                    if accepted_return is None:
                        raise PublicError('customization_return_terms_required','Accept the return terms before creating the job.',status=409)
                if admit_new is not None and assessed is None:
                    await admit_new(tx)
                carried = None
                if assessed is not None:
                    validate_carry = getattr(authority, 'carry_assessment', None)
                    if validate_carry is None:
                        raise ConnectionError('assessment_repair_unavailable')
                    try:
                        carried = await validate_carry(tx, binding, watch, assessed)
                    except PermissionError:
                        raise PublicError('assessment_repair_changed', 'The exact repair quote and custody are required.', status=409) from None
                    if carried is None:
                        raise ConnectionError('assessment_repair_unavailable')
                authorize_watch = getattr(authority, 'authorize_watch', None)
                if authorize_watch is not None:
                    try:
                        await authorize_watch(tx, binding, watch, completed_purchase)
                    except PermissionError:
                        raise PublicError('watch_authority_denied', 'The exact watch authority is required.', status=403) from None
                if accepted_return is not None:
                    physical_anchor = await anchor_for(tx,binding,watch,completed_purchase)
                    if physical_anchor is None:
                        raise ConnectionError('customization_custody_anchor_unavailable')
        except WatchDenial as denial:
            code, message_en, message_ar = denial.args
            return {"status": "denied", "code": code, "message_en": message_en,
                    "message_ar": message_ar, "payment_authority": False}
        if proof.next_actor == binding.buyer_id:
            raise PublicError("recovery_assignment_unavailable", "An independent recovery operator is required.", status=503)
        redeem = getattr(authority, 'redeem_allocation', None)
        if redeem is not None:
            try:
                await redeem(tx, binding)
            except PermissionError:
                raise PublicError("job_permission_denied", "Current job permission is required.", status=403) from None
        predecessor = (carried['assessment_order_id'] if carried is not None else completed_purchase if paid_base else None)
        if predecessor is not None:
            # Keep the original payment and custody history. Only exclusivity moves.
            transferred = await tx.fetchval('''UPDATE l08_orders SET commitment_successor_id=$2
                   WHERE id=$1 AND commitment_successor_id IS NULL RETURNING id''', predecessor, binding.order_id)
            if transferred is None:
                raise PublicError('allocation_binding_conflict', 'The prior commitment already has a successor.', status=409)
        # The source identity is a physical watch, not another listing allocation.
        order = await tx.fetchrow(
            """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,organization_id,
            quote_id,state,currency,total_minor,deadline,is_demo,order_kind)
            VALUES($1,$2,$3,$4,$5,$6,$7,'awaiting_notification','USD',$8,NULL,$9,$10)
            ON CONFLICT(id) DO NOTHING RETURNING *""",
            binding.order_id, binding.watch_id, watch["listing_id"], binding.buyer_id,
            proof.seller_id, binding.organization_id, binding.quote_id, binding.total_minor,
            watch["is_demo"], binding.order_kind,
        )
        if order is None:
            # Roll back grant redemption with the command; never attach to another order.
            raise PublicError("allocation_binding_conflict", "This job allocation could not be recorded.", status=409)
        snapshot = proof.money.model_dump(mode="json") | {
            "id": str(binding.quote_id), "owner_id": str(binding.buyer_id),
            "revision": binding.quote_revision, "policy_revision": binding.policy_revision, "request_id": str(binding.request_id),
            "request_revision": binding.request_revision, "assessment_id": str(binding.assessment_id),
            "assessment_revision": binding.assessment_revision,
            "accepted_terms_revision": binding.accepted_terms_revision,
            "accepted_line_ids": [str(value) for value in binding.accepted_line_ids],
        }
        if carried is not None:
            snapshot['assessment_fee_reference'] = {
                key: str(carried[key]) if isinstance(carried[key], UUID) else carried[key]
                for key in ('assessment_order_id','assessment_posting_id','assessment_offer_id',
                            'assessment_offer_revision','assessment_policy_revision','assessment_fee_minor')
            } | {'state': 'collected_on_assessment', 'included_in_payable_minor': False}
            await record_transition(tx, binding, carried)
        await retain(tx, order, snapshot, watch["listing_revision"], proof.seller_type)
        if binding.order_kind=='customization_job':
            await retain_customization_return(tx,binding,accepted_return,physical_anchor)
        await tx.execute(
            "INSERT INTO l13_job_bindings(order_id,binding) VALUES($1,$2::jsonb)",
            binding.order_id, json.dumps(binding.model_dump(mode="json")),
        )
        await tx.execute(
            """UPDATE l08_watches SET status='reserved',source_id=$2,source_kind=$3,
            revision=revision+1 WHERE id=$1""", binding.watch_id, binding.order_id, binding.order_kind,
        )
        await tx.execute(
            "INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)",
            binding.order_id, proof.next_actor,
        )
        await ensure_payment_notice(tx, order, request_id)
        await audit(tx, binding.order_id, "user:" + str(binding.actor_id), "allocate-job",
                    "Exact accepted job scope and retained economics", order["revision"])
        return {"status": "succeeded", "order": order_fact(order) | {"quote_revision": binding.quote_revision},
                "payment_authority": False}

    async def current_access(tx, outcome):
        await authorize(tx, recovery=True)
        if is_watch_denial(outcome):
            # Exact command retries can also attach the binding to older denials.
            await tx.execute(
                """INSERT INTO l13_job_denial_bindings(operation_id,binding) VALUES($1,$2::jsonb)
                   ON CONFLICT(operation_id) DO NOTHING""",
                UUID(outcome['id']), binding.model_dump_json(),
            )

    async def conflict_scope(tx, outcome):
        original = await original_job_binding(
            tx, outcome, binding.operation_key, binding.actor_id, binding.organization_id,
        )
        if original is None:
            raise unknown_allocation()
        try:
            await authorized_receipt(tx, original, outcome, authority)
        except (PermissionError, PublicError):
            raise unknown_allocation() from None

    try:
        return await command(pool, "user:" + str(binding.actor_id), binding.operation_key,
                             "allocate-job", binding.model_dump(), apply,
                             request_id=request_id, retain_result=current_access,
                             check_conflict_scope=conflict_scope)
    except (TimeoutError, ConnectionError):
        raise PublicError("job_authority_unavailable", "Job authorization timed out. Retry the same reference. انتهت مهلة إذن العمل. أعد المحاولة بالمرجع نفسه.", status=503) from None


async def check_recovery_authority(tx, binding, authority):
    if authority is None:
        raise PublicError('job_authority_unavailable', 'Current job permission is unavailable.', status=503)
    try:
        async with asyncio.timeout(PROVIDER_TIMEOUT_SECONDS):
            proof = CurrentJobDecision.model_validate(await authority.decision(tx, binding, recovery=True))
    except PermissionError:
        raise unknown_allocation() from None
    except (TimeoutError, ConnectionError, ValueError, TypeError):
        raise PublicError('job_authority_unavailable', 'Current job permission is unavailable.', status=503) from None
    if proof.binding != binding or proof.state != 'authorized':
        status = 503 if proof.state == 'pending' else 403
        raise PublicError('job_permission_denied', 'Current job permission is required.', status=status)


async def authorized_receipt(tx, binding, result, authority):
    # Match allocation's authority-before-watch lock order.
    await check_recovery_authority(tx, binding, authority)
    await lock_watch(tx, binding.watch_id)
    return result


async def lookup_job(pool, binding: JobBinding, *, authority):
    """Recover an exact original allocation only after current source authorization."""
    async with unit_of_work(pool) as tx:
        result = await operation(tx, 'user:' + str(binding.actor_id), binding.operation_key)
        original = await original_job_binding(
            tx, result, binding.operation_key, binding.actor_id, binding.organization_id,
        )
        if original != binding:
            raise unknown_allocation()
        return await authorized_receipt(tx, binding, result, authority)


async def recover_job(pool, operation_key, actor_id, organization_id, *, authority):
    async with unit_of_work(pool) as tx:
        result = await operation(tx, 'user:' + str(actor_id), operation_key)
        binding = await original_job_binding(tx, result, operation_key, actor_id, organization_id)
        if binding is None:
            raise unknown_allocation()
        return await authorized_receipt(tx, binding, result, authority)


def is_watch_denial(result):
    return result.get('status') == 'denied' and result.get('code') in {'watch_committed', 'stale_revision'}


async def original_job_binding(tx, result, operation_key, actor_id, organization_id):
    if result is None or organization_id is None:
        return None
    parameters = (str(actor_id), str(organization_id), operation_key)
    order_id = result.get('order', {}).get('id')
    if order_id:
        stored = await tx.fetchval(
            """SELECT binding FROM l13_job_bindings WHERE order_id=$1::text::uuid
               AND binding->>'actor_id'=$2 AND binding->>'organization_id'=$3
               AND binding->>'operation_key'=$4""",
            order_id, *parameters,
        )
    elif is_watch_denial(result):
        stored = await tx.fetchval(
            """SELECT binding FROM l13_job_denial_bindings WHERE operation_id=$1
               AND binding->>'actor_id'=$2 AND binding->>'organization_id'=$3
               AND binding->>'operation_key'=$4""",
            UUID(result['id']), *parameters,
        )
    else:
        return None
    return JobBinding.model_validate(decoded(stored)) if stored is not None else None


def unknown_allocation():
    return PublicError('operation_unknown', 'The original job allocation was not found.', status=404)
