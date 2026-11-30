"""Orders adapters for the published transaction-bound source contracts."""

import json
import os
from datetime import timedelta
from dataclasses import asdict, fields, is_dataclass, replace
from importlib import import_module
from uuid import UUID

from pydantic import StrictBool, TypeAdapter, ValidationError

from bt_contracts.orders.allocation.guarded_v3 import CurrentJobDecision
from bt_contracts.orders.brand_jobs.contract import Scope, SourceScope
from bt_contracts.orders.journal.v3 import (
    CurrentAuthority, PayoutTransferBinding, SavedSimulatedRecipient, VerifiedPayoutRecipient,
)
from bt_contracts.orders.refunds.v1 import Authority, Facts
from bt_contracts.orders.releases.v1 import Context, Snapshot
from bt_contracts_core.errors import PublicError


from .assessment_return import assessment_release_receipt, settlement_proof as assessment_settlement_proof
from .cancellation_decisions import (decision as cancellation_decision, refund_authority as cancellation_refund,
                                     requested as cancellation_requested, return_instruction as cancellation_return)
from .job_delivery_terms import current_terms as job_return_terms
from .customization_return import current_return as customization_return
from .job_release_fence import (acknowledge_one as acknowledge_job_release, authorize as authorize_job_release,
                                retain_physical_fence)
from .authority_transport import AuthorityTransport, transaction_deadline
from .consent_scope import require_consent_scope
from .carried_custody import carried_custody
from .physical_attestations import custody_attestation
from .custody_receipts import accepted_receipt_deadline, journal_source_id, retained_policy_revision
from .custody_scope import command_binding
from .job_grants import redeem
from .locked_facts import locked_facts
from .orders_kernel import decoded, dispute_held, lock_order
from .outside_watch import admit_allocation
from .recipients import refund_recipient
from .retained_money import retained_money
from .repair_continuity import Carry, authority_binding as repair_binding, predecessor as repair_predecessor
from .saved_seller_method import saved_method
from .seller_base import seller_base
from .sale_delivery_terms import resolve as sale_delivery_terms
from .sale_refund_basis import current as sale_refund_basis
from .service_work import active_hold
from .source_policy import (BusinessAssurance, ChargesPolicy, CollectionPolicy, CustodyPolicy, CustodyTerms,
                            FailedRefundPolicy, InspectionFact, JobCustodyPolicy, Qualification,
                            ReviewedRefundPolicy, SaleReleasePolicy, job_facts, sale_facts)


class SourcePorts:
    """Resolve owner-provided fences without treating a point-in-time read as authority."""

    def __init__(self, owner, transport=None, destination=None, *, path=None):
        self.owner = owner
        self.transport = transport
        self.destination = destination
        self.path = path
        setting = 'BT_ORDERS_' + owner.upper().replace('-', '_') + '_SOURCE_PORTS'
        module = os.environ.get(setting)
        self.implementation = import_module(module) if module else None

    async def read(self, name, schema, tx, *args, destination=None, binding=None, **kwargs):
        try:
            if self.implementation is not None:
                port = getattr(self.implementation, name, None)
                if port is None:
                    raise ConnectionError(f'{self.owner}_source_unavailable')
                value = await port(tx, *args, **kwargs)
                if is_dataclass(schema) and isinstance(value, schema):
                    for field in fields(schema):
                        if field.type is bool and type(getattr(value, field.name)) is not bool:
                            raise TypeError('Expected a boolean current source field')
                    return value
                return TypeAdapter(schema).validate_python(value, strict=True if is_dataclass(schema) else None)
            if self.transport is None:
                raise ConnectionError(f'{self.owner}_source_unavailable')
            if self.path is None:
                value = await self.transport.read(tx, destination or self.destination, name, binding)
            else:
                value = await self.transport.request_fence(tx, destination or self.destination, self.path, binding, method=name)
            return TypeAdapter(schema).validate_json(json.dumps(value), strict=True)
        except (ValidationError, TypeError):
            raise ConnectionError(f'{self.owner}_source_invalid') from None


class JobSources:
    def __init__(self, customization, service, owned_watch_reader=None, transport=None):
        self.customization = customization
        self.service = service
        self.owned_watch_reader = owned_watch_reader
        self.transport = transport

    async def authorize_watch(self, tx, binding, watch, completed_purchase):
        if binding.order_kind == 'customization_job':
            await require_consent_scope(tx, binding.request_id, binding.request_revision, binding.buyer_id, binding.organization_id)
        if self.transport is not None:
            await admit_allocation(tx, binding, watch, completed_purchase, self.transport)

    async def reserved_base(self, tx, binding, watch):
        return (binding.order_kind == 'customization_job' and watch['sale_mode'] == 'seller_base'
                and await seller_base(tx, binding, watch) is not None)

    async def owned_watch_base(self, tx, binding):
        if self.owned_watch_reader is not None and binding.order_kind == 'customization_job':
            return await self.owned_watch_reader(tx, binding)
        return None

    async def decision(self, tx, binding, *, recovery):
        source = self.service if binding.order_kind == 'service_job' else self.customization
        delegated = source.implementation is None and not recovery
        method = 'authorize_orders_allocation_grant' if delegated else 'allocation_decision'
        payload = {'allocation': binding, 'recovery': recovery}
        if recovery and source.implementation is None:
            original = decoded(await tx.fetchval(
                'SELECT binding FROM l13_job_bindings WHERE order_id=$1', binding.order_id,
            ))
            if original is not None and type(binding).model_validate(original) == binding:
                payload['order_authority'] = await locked_facts(tx, await lock_order(tx, binding.order_id))
        return await source.read(method, CurrentJobDecision, tx, binding, recovery=recovery, binding=payload)

    async def repair_predecessor(self, tx, binding):
        return await repair_predecessor(tx, binding)

    async def carry_assessment(self, tx, binding, watch, previous):
        fact = await repair_binding(tx, binding, watch, previous)
        if fact is None:
            return None
        payload = {'allocation': binding, 'assessment_order_authority': fact}
        proof = await self.service.read('maintenance_assessment_repair', Carry, tx, payload, binding=payload)
        native_fields = set(type(proof).model_fields) & set(fact)
        if (not all(getattr(proof, key) == fact[key] for key in native_fields)
                or proof.repair_collection_minor != binding.total_minor):
            raise PermissionError('assessment_repair_scope_changed')
        return fact

    async def redeem_allocation(self, tx, binding):
        await redeem(tx, binding.grant_id, binding.order_id, 'allocation', binding.operation_key)

    def owner(self, command):
        return self.service if command.kind == 'repair' else self.customization

    async def read_scope(self, name, tx, command, order, *args, binding):
        source = self.owner(command)
        if source.implementation is not None:
            return await source.read(name, Scope, tx, command, order, *args, binding=binding)
        local = await locked_facts(tx, order)
        current = binding | {'order_authority': local}
        if command.kind == 'customization':
            current['execution_watch_revision'] = local['watch_revision']
        remote = await source.read(name, SourceScope, tx, command, order, *args, binding=current)
        return Scope(**asdict(remote), order_id=str(local['order_id']),
                     allocation_current=local['commitment_current'], paid_held=local['paid_held'],
                     payment_operation_id=str(local['payment_operation_id']) if local['payment_operation_id'] else None,
                     payment_revision=local['payment_revision'])

    async def __call__(self, tx, command, order):
        binding = {'command': command, 'order_id': order['id']}
        if self.owner(command).implementation is None:
            allocation = decoded(await tx.fetchval(
                'SELECT binding FROM l13_job_bindings WHERE order_id=$1', order['id'],
            ))
            if allocation is None:
                raise ConnectionError('job_allocation_unavailable')
            binding['allocation'] = allocation
        return await self.read_scope('job_scope', tx, command, order, binding=binding)

    async def recovery_scope(self, tx, command, order, allocation):
        return await self.read_scope('job_recovery_scope', tx, command, order, allocation,
                                     binding={'command': command, 'allocation': allocation})

    async def operator_recovery_scope(self, tx, command, order, allocation, actor_id):
        return await self.read_scope('job_operator_recovery_scope', tx, command, order, allocation, actor_id,
                                     binding={'command': command, 'allocation': allocation, 'operator_id': actor_id})

    async def consume(self, tx, command, scope, allocation):
        local = self.customization.implementation is not None
        await require_consent_scope(tx, allocation.request_id, allocation.request_revision,
                                    allocation.buyer_id, allocation.organization_id)
        method = 'consume_execution_grant' if local else 'authorize_orders_execution_grant'
        payload = {'command': command, 'scope_revision': scope.source_revision, 'allocation': allocation}
        if not local:
            payload['order_authority'] = await locked_facts(tx, await lock_order(tx, UUID(scope.order_id)))
            payload['execution_watch_revision'] = payload['order_authority']['watch_revision']
        permitted = await self.customization.read(method, StrictBool, tx, command, scope, allocation, binding=payload)
        if permitted and not local:
            await redeem(tx, UUID(command.execution_grant_id), UUID(scope.order_id),
                         'execution', command.operation_id)
        return permitted


class RefundSources:
    def __init__(self, source):
        self.source = source

    async def authority(self, tx, command):
        try:
            return await self.source.read('refund_authority', Authority, tx, command, binding={'command': command})
        except PermissionError:
            # The facade maps revoked record access to its scoped denial.
            return Authority(actor_id=command.actor_id, organization_id=command.organization_id,
                             subject_id=command.subject_id, watch_id=command.watch_id,
                             can_refund=False, current_assignment=False)

    async def facts(self, tx, command):
        try:
            return await self.source.read('refund_basis', Facts, tx, command, binding={'command': command})
        except PermissionError:
            raise PublicError('refund_denied', 'Current refund access is required.', status=403) from None

    recipient = staticmethod(refund_recipient)


async def qualify_sale(source, tx, context, local, purpose, **specific):
    binding = {'context': context, 'order_authority': local, 'purpose': purpose, **specific}
    proof = await source.read('sale_actor_scope', Qualification, tx, binding, binding=binding)
    if ((proof.actor_id, proof.organization_id) != (UUID(str(context.actor_id)),
            UUID(str(context.organization_id)) if context.organization_id else None)
            or proof.actor_is_currently_qualified is not True):
        raise PermissionError('sale_scope_denied')
    if source.implementation is None and proof.qualified_through < await transaction_deadline(tx) + timedelta(seconds=1):
        raise ConnectionError('sale_scope_fence_short')
    return proof


class ReleaseSources:
    def __init__(self, source, recipients, qualification=None, assurance=None):
        self.source = source
        self.recipients = recipients
        self.qualification = qualification
        self.assurance = assurance

    async def current(self, tx, context, order_id):
        destination, binding = await self.order_binding(tx, context, order_id)
        if destination is not None and self.qualification is not None:
            return await self.compose_snapshot(tx, context, order_id, destination, binding)
        snapshot = await self.source.read(
            'release_current', Snapshot, tx, context, order_id, destination=destination, binding=binding,
        )
        if (snapshot.subject_id != order_id or snapshot.organization_id != context.organization_id
                or snapshot.responsible_operator_id != context.actor_id):
            return snapshot.model_copy(update={'recipient_verified': False})
        recipient = await self.payout_recipient(tx, context, order_id)
        if recipient is None:
            return snapshot.model_copy(update={'recipient_verified': False})
        return self.bind_recipient(snapshot, recipient)

    async def for_release(self,tx,context,order_id,operation_id):
        destination,binding = await self.order_binding(tx,context,order_id)
        if destination is None or self.qualification is None:
            return await self.current(tx,context,order_id)
        return await self.compose_snapshot(tx,context,order_id,destination,binding,operation_id=operation_id)

    async def consume_committed(self,pool,order_id):
        try:
            await acknowledge_job_release(pool,self.source.transport,order_id)
        except (ConnectionError,TimeoutError):
            # The durable relay can acknowledge; expiry also frees the source.
            return

    async def order_binding(self, tx, context, order_id):
        binding = {'context': context, 'order_id': order_id}
        if self.source.implementation is not None:
            return None, binding
        order = await lock_order(tx, order_id)
        binding['order_authority'] = await locked_facts(tx, order)
        return order_source(order['order_kind']), binding

    async def recovery(self, tx, context, order_id, movement):
        destination, binding = await self.order_binding(tx, context, order_id)
        if destination is not None and self.qualification is not None:
            return await self.compose_snapshot(tx, context, order_id, destination, binding, movement=movement)
        snapshot = await self.source.read(
            'release_recovery', Snapshot, tx, context, order_id, movement, destination=destination,
            binding=binding | {'movement': movement},
        )
        reserved = movement.destination
        reserved_current = getattr(self.recipients, 'reserved_transfer_current', None)
        if reserved_current is not None:
            if (snapshot.subject_id, snapshot.organization_id, snapshot.responsible_operator_id) != (
                order_id, context.organization_id, context.actor_id,
            ):
                return snapshot.model_copy(update={'recipient_verified': False})
            try:
                transfer = PayoutTransferBinding(transfer_id=movement.operation_id,
                    recipient=VerifiedPayoutRecipient.model_validate(reserved.model_dump()))
            except ValidationError:
                return snapshot.model_copy(update={'recipient_verified': False})
            verified = await reserved_current(tx, context, order_id, transfer)
            return self.bind_recipient(snapshot, reserved).model_copy(update={'recipient_verified': verified})
        verified = (
            snapshot.recipient_verified
            and (snapshot.recipient_id, snapshot.recipient_revision, snapshot.recipient_owner_id)
            == (reserved.id, reserved.revision, reserved.owner_id)
            and reserved.owner_id == (snapshot.organization_id or snapshot.seller_id)
            and reserved.organization_id == snapshot.organization_id
        )
        return snapshot.model_copy(update={'recipient_verified': verified})

    async def recovery_view(self,tx,context,order_id,movement):
        destination,binding = await self.order_binding(tx,context,order_id)
        if destination!='service-operations' or self.qualification is None:
            return await self.recovery(tx,context,order_id,movement)
        return await self.compose_snapshot(tx,context,order_id,destination,binding,movement=movement,history_only=True)

    async def compose_snapshot(self, tx, context, order_id, destination, binding, *, movement=None,
                               operation_id=None,history_only=False):
        local = binding['order_authority']
        org = local['organization_id']
        if org != context.organization_id or local['policy_revision'] is None:
            raise PermissionError('release_scope_denied')
        assigned = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE', order_id)
        if assigned != context.actor_id:
            raise PermissionError('release_responsibility_changed')
        method = 'release_recovery' if movement is not None else 'release_current'
        args = (context, order_id, movement) if movement is not None else (context, order_id)
        if movement is not None:
            binding = binding | {'movement': movement}
        custody = local['custody'] or {}
        actual = local['original_receipt'] or {}
        private = local['seller_kind'] == 'private' and local['order_kind'] == 'sale'
        role_revision = local['order_revision']
        held = bool(custody.get('held') or local['dispute_held'] or local['work_held'])
        policy = {}
        if destination == 'trust':
            qualification = await qualify_sale(self.qualification, tx, context, local, method)
            if qualification.operator_id != assigned:
                raise PermissionError('release_responsibility_changed')
            role_revision = qualification.assignment_revision or role_revision
            if private:
                finding = await self.source.read(method, InspectionFact, tx, *args, destination=destination,
                                                 binding=binding | {'qualification': qualification})
                policy = {'inspection_current': finding.inspection_current, 'inspection_pass': finding.inspection == 'passed',
                          'inspection_independent': qualification.expert_id not in (None, local['buyer_id'], local['seller_id']),
                          'inspection_actual_custody': local['original_expert_receipt'] is not None}
            else:
                assurance = await self.assurance.read('sale_business_assurance', BusinessAssurance, tx, binding,
                                                     binding=binding)
                policy = {'assurance_current': assurance.assurance_current}
        elif not history_only:
            try:
                quality = await authorize_job_release(tx,context,local,self.source.transport,
                    operation_id=movement.operation_id if movement is not None else operation_id)
            except (ConnectionError,PermissionError,ValueError):
                if movement is not None or operation_id is not None:
                    raise ConnectionError('job_release_policy_unavailable') from None
                # A historical transfer may still be shown as held without
                # implying that a new recovery or settlement is authorized.
                quality = None
                held |= movement is not None
            if quality is not None:
                role_revision = quality.responsibility_revision
                held |= quality.work_held
                policy = quality.model_dump(exclude={'responsible_operator_id','responsibility_revision','work_held'})

        recipient = movement.destination if movement is not None else await self.payout_recipient(tx, context, order_id)
        verified = recipient is not None and (recipient.owner_id, recipient.organization_id) == (org or local['seller_id'], org)
        if movement is not None and recipient is not None:
            try:
                exact = PayoutTransferBinding(transfer_id=movement.operation_id,
                                               recipient=VerifiedPayoutRecipient.model_validate(recipient.model_dump()))
            except ValidationError:
                verified = False
            else:
                check = getattr(self.recipients, 'reserved_transfer_current', None)
                if check is not None:
                    verified = verified and await check(tx, context, order_id, exact)
                else:
                    saved = await self.recipients.read('reserved_transfer_current', StrictBool, tx, context, order_id, exact,
                                                       binding={'context': context, 'order_id': order_id, 'transfer': exact})
                    verified = verified and saved is True
        money = local['money']
        kinds = {'sale': local['seller_kind'] + '_watch', 'service_job': 'service', 'customization_job': 'customization'}
        defaults = dict(inspection_current=False, inspection_pass=False, inspection_independent=False,
                        inspection_actual_custody=False, assurance_current=False, quality_current=False, quality_pass=False,
                        quality_actual_tests=False, quality_fit_checked=False, quality_returned_parts_checked=False,
                        assessor_id=None, approver_id=None, quality_reviewer_id=None)
        return Snapshot(subject_id=order_id, watch_id=local['watch_id'], watch_revision=local['watch_revision'],
                        revision=local['payment_revision'], seller_id=local['seller_id'], buyer_id=local['buyer_id'],
                        organization_id=org, kind=kinds[local['order_kind']], quote_id=local['quote_id'],
                        quote_revision=local['quote_revision'], policy_revision=local['policy_revision'], currency='USD',
                        principal_minor=money['price_minor'], buyer_fee_minor=money['buyer_fee_minor'],
                        business_fee_minor=money['seller_commission_minor'], shipping_minor=money['shipping_minor'],
                        tax_minor=money['tax_minor'], total_minor=money['payable_minor'], accepted_economics=True,
                        accepted_fee_line=True, payment_state='paid_held' if local['paid_held'] else 'pending',
                        payment_operation_id=local['payment_operation_id'], payment_revision=local['payment_revision'],
                        held_principal_minor=0, refunded_minor=local['refunded_minor'], refund_reserved_minor=local['refund_reserved_minor'],
                        recipient_id=recipient.id if recipient else None,
                        recipient_revision=recipient.revision if recipient else None,
                        recipient_owner_id=recipient.owner_id if recipient else None,
                        recipient_verified=verified, dispute_window_hours=actual.get('accepted_window_hours') or (72 if private else 168),
                        receipt=None, hold_state='held' if held else 'clear', hold_revision=local['payment_revision'],
                        sources_current=local['commitment_current'], active_release_operation_id=local['active_release_operation_id'],
                        responsible_operator_id=assigned, responsibility_revision=role_revision, **(defaults | policy))

    @staticmethod
    def bind_recipient(snapshot, recipient):
        return snapshot.model_copy(update={
            'recipient_id': recipient.id,
            'recipient_revision': recipient.revision,
            'recipient_owner_id': recipient.owner_id,
            'recipient_verified': (
                recipient.owner_id == (snapshot.organization_id or snapshot.seller_id)
                and recipient.organization_id == snapshot.organization_id
            ),
        })

    async def payout_recipient(self, tx, context, order_id):
        order = await lock_order(tx, order_id)
        organization_id = order['organization_id']
        if organization_id != context.organization_id:
            raise PermissionError('current_payout_destination_unavailable')
        subject_id = organization_id or order['seller_id']
        recipient = await self.recipients.read(
            'payout_recipient_current', VerifiedPayoutRecipient | None, tx, context, order_id, subject_id,
            binding={'context': context, 'order_id': order_id, 'subject_id': subject_id},
        )
        if recipient is not None and (
            recipient.owner_id != subject_id or recipient.organization_id != organization_id
        ):
            raise PermissionError('current_payout_destination_unavailable')
        if recipient is None:
            return None
        return SavedSimulatedRecipient.model_validate(recipient.model_dump())

    async def bind_transfer(self, tx, context, movement):
        try:
            expected = PayoutTransferBinding(
                transfer_id=movement.operation_id,
                recipient=VerifiedPayoutRecipient.model_validate(movement.destination.model_dump()),
            )
            confirmed = await self.recipients.read(
                'bind_transfer', PayoutTransferBinding, tx, context, movement.order_id, expected,
                binding={'context': context, 'order_id': movement.order_id, 'transfer': expected},
            )
        except ValidationError:
            raise PermissionError('payout_transfer_recipient_invalid') from None
        if confirmed != expected:
            raise PermissionError('payout_transfer_binding_mismatch')

    async def matches_recipient(self, tx, movement):
        context = Context(actor_id=movement.actor_id, organization_id=movement.organization_id)
        try:
            current = await self.payout_recipient(tx, context, movement.order_id)
        except PermissionError:
            return False
        return movement.destination == current

    async def recipient(self, tx, command, snapshot):
        context = Context(actor_id=command.actor_id, organization_id=command.organization_id)
        destination = await self.payout_recipient(tx, context, command.subject_id)
        if destination is None or (destination.id, destination.revision, destination.owner_id) != (
            command.recipient_id, command.recipient_revision, snapshot.recipient_owner_id,
        ):
            raise PermissionError('current_payout_destination_unavailable')
        return destination


async def release_policy(tx, movement, release, local, economics, *, sale_policy=None):
    context = Context(actor_id=movement.actor_id, organization_id=movement.organization_id)
    pending = local['active_release_operation_id'] == movement.operation_id
    original = movement
    if pending:
        # Recovery may use a replacement current operator, but the signed
        # transfer and its destination never change.
        persisted = decoded(await tx.fetchval('SELECT request FROM l13_money_operations WHERE id=$1 AND order_id=$2',
                                              movement.operation_id, movement.order_id))
        if persisted is None:
            raise ConnectionError('release_movement_unavailable')
        from bt_contracts.orders.journal.v3 import Movement
        original = Movement.model_validate(persisted)
        if original.model_copy(update={'actor_id': movement.actor_id}) != movement:
            raise PermissionError('original_movement_changed')
    if local['order_kind']=='customization_job' and await customization_return(tx,movement.order_id) is None:
        raise ConnectionError('customization_return_terms_unavailable')
    snapshot = await release.compose_snapshot(tx, context, movement.order_id, order_source(local['order_kind']),
        {'context': context, 'order_id': movement.order_id, 'order_authority': local},
        movement=original if pending else None, operation_id=movement.operation_id)
    proof = local['original_receipt'] or {}
    record = local['custody'] or {}
    minimum = 72 if snapshot.kind == 'private_watch' else 168
    deadline = accepted_receipt_deadline(proof, minimum)
    ready = (snapshot.sources_current and snapshot.recipient_verified and deadline is not None
             and record.get('state') == proof.get('state') == 'received'
             and proof.get('watch_revision') == local['watch_revision']
             and proof.get('receipt_id') is not None
             and journal_source_id(movement.order_id, proof['receipt_id']) == movement.source_id
             and proof.get('revision') == movement.source_revision
             and record.get('buyer_received_at') == proof.get('buyer_received_at'))
    if snapshot.kind == 'private_watch':
        ready = ready and all((snapshot.inspection_current, snapshot.inspection_pass,
                               snapshot.inspection_independent, snapshot.inspection_actual_custody))
    elif snapshot.kind in ('dealer_watch', 'brand_watch'):
        ready = ready and snapshot.assurance_current
    else:
        roles = (snapshot.assessor_id, snapshot.approver_id, snapshot.quality_reviewer_id)
        ready = ready and None not in roles and len(set(roles)) == 3 and all((snapshot.quality_current,
            snapshot.quality_pass, snapshot.quality_actual_tests, snapshot.quality_fit_checked,
            snapshot.quality_returned_parts_checked))
    if sale_policy is not None:
        ready = ready and (snapshot.kind != 'private_watch' or sale_policy.private_inspection_satisfied)
    collected = await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l13_money_operations WHERE order_id=$1
        AND kind IN ('failed_authentication','job_fee') AND state='confirmed')''', movement.order_id)
    return CurrentAuthority(request=movement, money=economics, valid_until=await transaction_deadline(tx),
        permitted=True, responsible_actor_id=snapshot.responsible_operator_id, permitted_refund_minor=0,
        private_sale=snapshot.kind == 'private_watch', release_ready=bool(ready),
        received_at=proof.get('last_receipt_at') if ready else None, window_ends_at=deadline if ready else None,
        hold=snapshot.hold_state != 'clear', fee_already_collected=collected is True)


def order_source(kind):
    if kind == 'sale':
        return 'trust'
    if kind in {'customization_job', 'service_job'}:
        return 'service-operations'
    raise ConnectionError('order_source_unavailable')


class CustodySources:
    def __init__(self, source, facts_schema, qualification=None, terms=None, assurance=None):
        self.source = source
        self.facts_schema = facts_schema
        self.qualification = qualification
        self.terms = terms
        self.assurance = assurance

    async def __call__(self, tx, context, order_id):
        return await self.current(tx, context, order_id)

    async def for_command(self, tx, context, order_id, handoff):
        return await self.current(tx, context, order_id, handoff=handoff)

    async def current(self, tx, context, order_id, *, handoff=None):
        binding = await command_binding(tx, order_id)
        if binding is None:
            raise ConnectionError('custody_binding_unavailable')
        policy_revision = await retained_policy_revision(tx, order_id, decoded(binding['snapshot']))
        record = decoded(binding['body'])
        order_binding = {
            key: binding[key] for key in ('watch_id', 'watch_revision', 'quote_id', 'quote_revision',
                                          'buyer_id', 'seller_id', 'organization_id', 'order_kind')
        }
        order_binding['policy_revision'] = policy_revision
        current = {key: record.get(key) for key in ('revision', 'custodian', 'state', 'receipt_id')} if record else None
        request = {'context': context, 'order_id': order_id, 'order': order_binding, 'custody': current}
        if self.source.implementation is None:
            order = await lock_order(tx, UUID(str(order_id)))
            order_authority = await locked_facts(tx, order)
            if order_authority['watch_revision'] != order_binding['watch_revision']:
                raise ConnectionError('custody_binding_changed')
            request['order_authority'] = order_authority
        parameters = {}
        if handoff is not None:
            if handoff.get('handoff_replay') is True:
                request['handoff_replay'] = True
            request['handoff'] = {key: value for key, value in handoff.items() if key != 'handoff_replay'}
            if not request['handoff'].get('receipt_claim'):
                request['handoff']['receipt_claim'] = None
            parameters['handoff'] = handoff
        if binding['order_kind'] == 'sale' and self.qualification is not None and self.source.implementation is None:
            qualification = await qualify_sale(self.qualification, tx, context, request['order_authority'],
                                               'custody_current', handoff=request.get('handoff'),
                                               replay=request.get('handoff_replay', False))
            policy = await self.source.read('custody_current', CustodyPolicy, tx, context, order_id,
                                            destination='trust', binding=request | {'qualification': qualification})
            if getattr(self.terms, 'transport', None) is None:
                terms = await self.terms.read('sale_custody_terms', CustodyTerms, tx, request, binding=request)
            else:
                terms = await sale_delivery_terms(self.terms, tx, request, qualification, inspection=policy)
            assurance = None
            if binding['seller_type'] != 'private':
                assurance = await self.assurance.read('sale_business_assurance', BusinessAssurance, tx, request, binding=request)
            facts = sale_facts(request['order_authority'], qualification, terms, policy,
                               assurance=assurance, facts_type=self.facts_schema)
            if (request.get('handoff', {}).get('action') == 'return_receipt' and facts.route == 'private'
                    and policy.inspection_current and policy.inspection == 'failed'):
                collection = await tx.fetchrow('''SELECT m.id,m.revision FROM l13_money_operations m
                    JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
                    WHERE m.order_id=$1 AND m.kind='failed_authentication' AND m.state='confirmed'
                      AND m.request->>'source_revision'=$2 AND p.total_minor=m.amount_minor AND p.currency='USD' ''',
                    UUID(str(order_id)), str(policy.inspection_revision))
                if collection is not None:
                    facts = replace(facts, collection_confirmed=True, collection_operation_id=str(collection['id']),
                                    collection_revision=collection['revision'])
        elif (binding['order_kind'] != 'sale' and self.qualification is not None
                and self.source.implementation is None):
            attestation = await custody_attestation(tx, order_id, binding['watch_id'], context, request.get('handoff'))
            request['attestation'] = attestation
            carried, custom_origin = None, None
            if (binding['order_kind']=='service_job' and request.get('handoff_replay') is not True
                    and (record is None or record.get('carried_custody') is not None)):
                carried = await carried_custody(tx, order_id, binding['watch_id'], binding['watch_revision'])
            if carried is not None:
                request['carried_custody'] = carried
            canonical_id = UUID(str(order_id))
            if binding['order_kind']=='customization_job':
                customization = await customization_return(tx,canonical_id)
                if customization is None:
                    raise ConnectionError('customization_return_terms_unavailable')
                request['customization_delivery_terms'], request['customization_custody_anchor'] = customization
                terms, custom_origin = customization[0]['terms'], customization[1]
            else:
                terms = await job_return_terms(tx,canonical_id)
                request['job_delivery_terms'] = terms
            job = await tx.fetchval('''SELECT r.receipt FROM l21_brand_jobs j
                JOIN l21_brand_job_operations r ON r.job_id=j.id AND r.operation_id=j.binding->>'operation_id'
                WHERE j.order_id=$1 AND r.receipt->>'state'='authorized' LIMIT 1''',canonical_id)
            request['job_receipt'] = decoded(job)
            is_return = (request.get('handoff') or {}).get('action') == 'return_receipt'
            instruction = await cancellation_return(tx,canonical_id) if is_return else None
            if instruction is not None:
                request['return_instruction'] = {'operation_id':str(instruction['instruction_id']),
                    'revision':instruction['instruction_revision'],'recipient':str(instruction['recipient_id'])}
            physical_fence = None
            finished = ((request.get('handoff') or {}).get('action')=='buyer_receipt'
                        and request.get('handoff_replay') is not True)
            if finished:
                if await cancellation_requested(tx,canonical_id):
                    raise PermissionError('job_handoff_requires_controlled_return')
                # This source acquires the separate handoff quality/work lease
                # over the exact custody payload, not the later payout operation.
                try:
                    physical_fence = await self.source.transport.request_fence(tx,'service-operations',
                        '/internal/v1/orders-authority',request,method='custody_current',receipt=True)
                    policy = JobCustodyPolicy.model_validate(physical_fence.result)
                except (ValueError,TypeError):
                    raise ConnectionError('job_handoff_fence_unavailable') from None
            else:
                policy = await self.source.read('custody_current',JobCustodyPolicy,tx,context,order_id,
                                                destination='service-operations',binding=request)
            final_action = (request.get('handoff') or {}).get('action') in ('buyer_receipt','return_receipt')
            if final_action:
                if (terms is None or (policy.address,policy.accepted_window_hours) != (terms['address'],terms['accepted_window_hours'])
                        or tuple(map(str,policy.recipients)) != (terms['recipient_id'],)):
                    raise ConnectionError('job_delivery_terms_unverified')
                if request.get('handoff_replay') is not True:
                    claim = request['handoff'].get('receipt_claim') or {}
                    if (claim.get('return_mode'),claim.get('return_address')) != (terms['mode'],terms['address']):
                        raise PermissionError('job_delivery_observation_changed')
            if instruction is not None and (policy.approved_return is None or
                    (policy.approved_return.operation_id,policy.approved_return.revision,policy.approved_return.recipient) != (
                    str(instruction['instruction_id']),instruction['instruction_revision'],str(instruction['recipient_id']))):
                raise ConnectionError('job_return_instruction_unverified')
            if policy.approved_proof_operation is not None and (attestation is None or (
                policy.approved_proof_operation, policy.approved_proof_digest
            ) != (attestation.operation_id, attestation.proof_sha256)):
                raise ConnectionError('custody_attestation_unverified')
            responsible = await tx.fetchval('''SELECT operator_id FROM l13_payment_recovery_assignments
                                              WHERE order_id=$1 FOR SHARE''', UUID(order_id))
            if policy.operator_id != responsible:
                raise PermissionError('custody_responsibility_changed')
            if physical_fence is not None:
                retained_job = request['job_receipt'] or {}
                if (policy.quality_current_pass is not True or policy.quality_revision is None
                        or retained_job.get('state')!='authorized' or not retained_job.get('job_id')):
                    raise ConnectionError('job_handoff_fence_unavailable')
                try:
                    await retain_physical_fence(tx,order_id=canonical_id,organization_id=binding['organization_id'],
                        job_id=UUID(retained_job['job_id']),operation_id=request['handoff']['operation_id'],proof=physical_fence)
                except ValueError:
                    raise ConnectionError('job_handoff_fence_unavailable') from None
            locked = request['order_authority']
            unpaid_return = (custom_origin is not None and instruction is not None and is_return
                and locked['state'] in ('awaiting_notification','awaiting_payment','payment_unknown','expired_fenced')
                and locked['payment_operation_id'] is None and not locked['money_reconciliation']
                and not locked['dispute_held'] and not await tx.fetchval('''SELECT EXISTS(
                    SELECT 1 FROM l13_payment_attempts WHERE order_id=$1 AND state<>'declined')''',canonical_id))
            facts = job_facts(locked,policy,self.facts_schema,carried=carried,customization=custom_origin,
                              return_mode=terms['mode'] if terms is not None else None,unpaid_return=bool(unpaid_return))
        else:
            facts = await self.source.read(
                'custody_current', self.facts_schema, tx, context, order_id,
                destination=order_source(binding['order_kind']), binding=request, **parameters,
            )
        route = binding['seller_type'] if binding['order_kind'] == 'sale' else 'job'
        if (facts.watch_id, facts.watch_revision, facts.quote_id, facts.quote_revision,
                facts.policy_revision, facts.buyer_id, facts.seller_id, facts.route) != (
            str(binding['watch_id']), binding['watch_revision'], str(binding['quote_id']),
            binding['quote_revision'], policy_revision, str(binding['buyer_id']), str(binding['seller_id']), route,
        ) or (record is not None and facts.custodian != record['custodian']):
            raise ConnectionError('custody_binding_changed')
        if route == 'job' and await active_hold(tx, UUID(order_id)):
            return replace(facts, work_held=True)
        return facts


def compose(current_sources, custody_facts, transport=None, *, recipients=None, owned_watch_reader=None):
    transport = transport if transport is not None else AuthorityTransport()
    jobs = JobSources(SourcePorts('catalog', transport, 'catalog'),
                      SourcePorts('service-operations', transport, 'service-operations'), owned_watch_reader, transport)
    trust = SourcePorts('trust', transport, 'trust')
    remedies = SourcePorts('sale-remedies', transport, 'trust', path='/internal/v1/orders/dispute-remedy-authority')
    service = jobs.service
    inspection = SourcePorts('inspection', transport, 'trust', path='/internal/v1/private-inspection-assignment-authority')
    assurance = SourcePorts('assurance', transport, 'catalog')
    sale_terms = SourcePorts('sale-custody-terms', transport, 'catalog')
    provenance = SourcePorts('operation-provenance')
    recipient_source = SourcePorts('payout-recipients', transport, 'payout-recipients')
    if recipients is not None and (recipient_source.implementation is None
                                    and not os.environ.get('BT_PAYOUT_RECIPIENTS_ORDERS_AUTHORITY_PATH')):
        recipient_source = recipients
    release = ReleaseSources(SourcePorts('release', transport), recipient_source, inspection, assurance)

    async def money_policy(tx, movement, producer):
        source = {'trust': trust, 'service-operations': service}[producer]
        order = await lock_order(tx, movement.order_id)
        if (order['order_kind'] == 'sale') != (producer == 'trust'):
            raise ConnectionError('money_policy_producer_mismatch')
        quote = await tx.fetchrow(
            'SELECT quote_id,quote_revision,snapshot FROM l13_order_quotes WHERE order_id=$1', movement.order_id,
        )
        if quote is None or (quote['quote_id'], quote['quote_revision']) != (movement.quote_id, movement.quote_revision):
            raise ConnectionError('money_policy_quote_unavailable')
        snapshot = decoded(quote['snapshot'])
        try:
            economics = retained_money(snapshot, order['order_kind'])
        except PublicError:
            raise ConnectionError('money_policy_quote_invalid') from None
        binding = {'movement': movement, 'money': economics}
        if movement.kind == 'refund':
            cancellation = await cancellation_refund(tx, order, movement, economics)
            if cancellation is not None:
                return cancellation
        if movement.kind == 'release' and order.get('buyer_returned_at') is not None:
            assessment_fee = await assessment_release_receipt(tx, movement)
            if assessment_fee is not None:
                duty = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE',
                                         movement.order_id)
                if (movement.actor_id != duty or duty != assessment_fee['recovery_operator_id'] or order['state'] != 'paid_held'
                        or await dispute_held(tx, movement.order_id) or await active_hold(tx, movement.order_id)):
                    raise PermissionError('assessment_fee_scope_denied')
                await assessment_settlement_proof(tx,order,movement,economics,assessment_fee,service)
                if assessment_fee['settlement_state'] is not None:
                    transfer = PayoutTransferBinding(transfer_id=movement.operation_id,
                        recipient=VerifiedPayoutRecipient.model_validate(movement.destination.model_dump()))
                    recipient_current = getattr(release.recipients, 'reserved_transfer_current', None)
                    if recipient_current is None or not await recipient_current(tx,
                        Context(actor_id=movement.actor_id, organization_id=movement.organization_id), movement.order_id, transfer):
                        raise PermissionError('assessment_fee_recipient_changed')
                return CurrentAuthority(request=movement, money=economics, valid_until=await transaction_deadline(tx),
                    permitted=True, responsible_actor_id=movement.actor_id, permitted_refund_minor=0, fee_already_collected=False,
                    hold=False, release_ready=True, received_at=assessment_fee['received_at'],
                    window_ends_at=assessment_fee['received_at'])
        if order['order_kind'] != 'sale':
            # D24, reviewed remedies and the original assessment fee are separate
            # from ordinary job payout; there is no generic job money authority.
            if movement.kind != 'release' or movement.release_amounts.transfer_minor == 0:
                raise ConnectionError('job_money_basis_unavailable')
            return await release_policy(tx,movement,release,await locked_facts(tx,order),economics)
        if source.implementation is None:
            binding['order_authority'] = await locked_facts(tx, order)
            if movement.kind == 'failed_authentication':
                original = decoded(await tx.fetchval(
                    'SELECT request FROM l13_money_operations WHERE id=$1 AND order_id=$2',
                    movement.operation_id, movement.order_id,
                ))
                if original is not None:
                    if original != movement.model_dump(mode='json'):
                        raise PermissionError('original_movement_changed')
                    binding['reserved_method'] = movement.method
                else:
                    method = await saved_method(tx, order['seller_id'])
                    if method is None or not method == movement.method:
                        raise PermissionError('seller_method_changed')
                    binding['saved_method'] = method
                context = Context(actor_id=movement.actor_id, organization_id=movement.organization_id)
                qualification = await qualify_sale(inspection, tx, context, binding['order_authority'], 'failed_authentication')
                result = await source.read('money_policy', CollectionPolicy, tx, movement,
                                           binding=binding | {'qualification': qualification})
                responsible = await tx.fetchval('''SELECT operator_id FROM l13_payment_recovery_assignments
                                                   WHERE order_id=$1 FOR SHARE''', movement.order_id)
                if responsible is None or responsible != qualification.operator_id:
                    raise PermissionError('collection_responsibility_changed')
                local = binding['order_authority']
                return CurrentAuthority(request=movement, money=economics, valid_until=await transaction_deadline(tx),
                                        permitted=result.permitted, permitted_refund_minor=result.permitted_refund_minor,
                                        private_sale=local['seller_kind'] == 'private', inspection_failed=result.inspection_failed,
                                        responsible_actor_id=responsible, hold=local['dispute_held'] or local['money_reconciliation'])
            local = binding['order_authority']
            if movement.kind == 'release' and movement.release_amounts.transfer_minor == 0:
                context = Context(actor_id=movement.actor_id, organization_id=movement.organization_id)
                responsible = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE',
                                               movement.order_id)
                if (responsible, local['organization_id']) != (movement.actor_id, movement.organization_id):
                    raise PermissionError('charges_settlement_scope_denied')
                cancellation = await cancellation_decision(tx, movement.order_id)
                if cancellation is None:
                    result = await source.read('charges_settlement', ChargesPolicy, tx, movement, binding=binding)
                    charges_approved = (result.authorizes(movement,economics)
                        and bool(await tx.fetchval('''SELECT 1 FROM l24_sale_refund_bases b
                          JOIN l13_money_operations m ON m.id=b.movement_id AND m.order_id=b.order_id
                          WHERE b.order_id=$1 AND b.decision_id=$2 AND m.kind='refund' AND m.state='confirmed' ''',
                          movement.order_id,result.reasoned_decision_id)))
                else:
                    charges_approved = (
                        cancellation['phase'] in ('paid_before_dispatch','verified_return','resolved_incident')
                        and cancellation['refund_principal_minor'] == economics.price_minor
                        and cancellation['fees_refunded_minor'] == 0
                    )
                fees = await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l13_money_operations m
                    JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
                    WHERE m.order_id=$1 AND m.kind IN ('failed_authentication','job_fee') AND m.state='confirmed'
                    AND p.total_minor=m.amount_minor AND p.currency='USD')''', movement.order_id)
                charges = movement.release_amounts
                exact = (charges.shipping_minor, charges.tax_minor, charges.gross_minor) == (
                    economics.shipping_minor, economics.tax_minor, economics.shipping_minor + economics.tax_minor,
                )
                return CurrentAuthority(request=movement, money=economics, valid_until=await transaction_deadline(tx),
                    permitted=True, responsible_actor_id=responsible, permitted_refund_minor=0, release_ready=False,
                    charges_ready=bool(charges_approved and exact and local['payment_operation_id'] is not None
                                       and local['refunded_minor'] == economics.refundable_max_minor
                                       and local['refund_reserved_minor'] == 0 and local['commitment_current']),
                    hold=bool(local['work_held'] or local['dispute_held'] or (local['custody'] or {}).get('held')),
                    private_sale=local['seller_kind'] == 'private', fee_already_collected=fees is True)
            if movement.kind in ('refund', 'release') and producer == 'trust':
                context = Context(actor_id=movement.actor_id, organization_id=movement.organization_id)
                remedy = await sale_refund_basis(remedies, tx, local, movement) if movement.kind == 'refund' else None
                scoped = {'sale_refund_basis': remedy} if remedy is not None else {}
                qualification = await qualify_sale(inspection, tx, context, local, movement.kind, **scoped)
                binding |= scoped | {'qualification': qualification}
                if movement.kind == 'refund':
                    schema = ReviewedRefundPolicy if remedy else FailedRefundPolicy
                    result = await source.read('money_policy', schema, tx, movement, binding=binding)
                    expected = remedy.principal_minor if remedy else economics.price_minor
                    if (result.permitted_refund_minor != expected
                            or movement.original_payment_attempt_id != local['payment_operation_id']):
                        raise PermissionError('refund_binding_changed')
                    return CurrentAuthority(request=movement, money=economics, valid_until=await transaction_deadline(tx),
                        permitted=True, responsible_actor_id=remedy.executor_id if remedy else qualification.operator_id,
                        permitted_refund_minor=expected, inspection_failed=result.inspection_failed,
                        private_sale=local['seller_kind'] == 'private', hold=local['dispute_held'] or local['money_reconciliation'])
                if local['seller_kind'] != 'private':
                    proof = await assurance.read('sale_business_assurance', BusinessAssurance, tx, binding, binding=binding)
                    binding['business_assurance_current'] = proof.assurance_current
                permitted = await source.read('money_policy', SaleReleasePolicy, tx, movement, binding=binding)
                return await release_policy(tx, movement, release, local, economics, sale_policy=permitted)
        authority = await source.read('money_policy', CurrentAuthority, tx, movement, binding=binding)
        if authority.money.model_dump(mode='json') != economics:
            raise ConnectionError('money_policy_economics_changed')
        if movement.kind == 'release' and (
            await dispute_held(tx, movement.order_id)
            or ((binding.get('order_authority') or {}).get('custody') or {}).get('held') is True
            or (order['order_kind'] != 'sale' and await active_hold(tx, movement.order_id))
        ):
            return authority.model_copy(update={'hold': True})
        return authority

    async def dispute_hold_authority(tx, binding, *, replay):
        # The authenticated ingress verifies the Trust-owned durable open intent.
        # Orders independently verifies receipt, participant and the payout race.
        if binding.kind == 'open' and trust.implementation is None:
            return True
        return await trust.read('dispute_hold_authority', StrictBool, tx, binding, replay=replay,
                                binding={'intent': binding, 'replay': replay})

    async def verify_provenance(tx, selection):
        return await provenance.read('verify_operation_provenance', StrictBool, tx, selection)

    return current_sources(
        job_allocation_authority=jobs,
        catalog_job_authority=jobs.customization,
        brand_job_current_reader=jobs,
        custody_current_reader=CustodySources(SourcePorts('custody', transport), custody_facts, inspection,
                                              sale_terms, assurance),
        refund_current_provider=RefundSources(SourcePorts('refund', transport, 'trust')),
        release_current_provider=release,
        payout_recipient_identity=SourcePorts('identity', transport, 'identity'),
        service_job_authority=service,
        inspection_assignment=inspection,
        sale_custody_terms=sale_terms,
        intake_authority=SourcePorts('intake', transport, 'service-operations'),
        outside_intake_authority=SourcePorts('outside-intake', transport, 'service-operations'),
        money_policy_reader=money_policy,
        dispute_hold_authority=dispute_hold_authority,
        sale_remedy_authority=remedies,
        operation_provenance_reader=verify_provenance if provenance.implementation else None,
    )
