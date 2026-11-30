"""Orders adapters for the published transaction-bound source contracts."""

import json
import os
from dataclasses import fields, is_dataclass
from importlib import import_module
from uuid import UUID

from pydantic import StrictBool, TypeAdapter, ValidationError

from bt_contracts.orders.allocation.guarded_v3 import CurrentJobDecision
from bt_contracts.orders.brand_jobs.contract import Scope
from bt_contracts.orders.journal.v3 import (
    CurrentAuthority, PayoutTransferBinding, SavedSimulatedRecipient, VerifiedPayoutRecipient,
)
from bt_contracts.orders.refunds.v1 import Authority, Facts
from bt_contracts.orders.releases.v1 import Context, Snapshot
from bt_contracts_core.errors import PublicError


from .authority_transport import AuthorityTransport
from .custody_receipts import retained_policy_revision
from .custody_scope import command_binding
from .job_grants import redeem
from .orders_kernel import decoded, dispute_held, lock_order
from .recipients import refund_recipient
from .retained_money import retained_money


class SourcePorts:
    """Resolve owner-provided fences without treating a point-in-time read as authority."""

    def __init__(self, owner, transport=None, destination=None):
        self.owner = owner
        self.transport = transport
        self.destination = destination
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
            value = await self.transport.read(tx, destination or self.destination, name, binding)
            return TypeAdapter(schema).validate_json(json.dumps(value), strict=True)
        except (ValidationError, TypeError):
            raise ConnectionError(f'{self.owner}_source_invalid') from None


class JobSources:
    def __init__(self, customization, service):
        self.customization = customization
        self.service = service

    async def decision(self, tx, binding, *, recovery):
        source = self.service if binding.order_kind == 'service_job' else self.customization
        delegated = source.implementation is None and not recovery
        method = 'authorize_orders_allocation_grant' if delegated else 'allocation_decision'
        return await source.read(method, CurrentJobDecision, tx, binding, recovery=recovery,
                                 binding={'allocation': binding, 'recovery': recovery})

    async def redeem_allocation(self, tx, binding):
        await redeem(tx, binding.grant_id, binding.order_id, 'allocation', binding.operation_key)

    def owner(self, command):
        return self.service if command.kind == 'repair' else self.customization

    async def __call__(self, tx, command, order):
        source = self.owner(command)
        binding = {'command': command, 'order_id': order['id']}
        if source.implementation is None:
            allocation = decoded(await tx.fetchval(
                'SELECT binding FROM l13_job_bindings WHERE order_id=$1', order['id'],
            ))
            if allocation is None:
                raise ConnectionError('job_allocation_unavailable')
            binding['allocation'] = allocation
        return await source.read('job_scope', Scope, tx, command, order, binding=binding)

    async def recovery_scope(self, tx, command, order, allocation):
        return await self.owner(command).read('job_recovery_scope', Scope, tx, command, order, allocation,
                                              binding={'command': command, 'allocation': allocation})

    async def operator_recovery_scope(self, tx, command, order, allocation, actor_id):
        return await self.owner(command).read(
            'job_operator_recovery_scope', Scope, tx, command, order, allocation, actor_id,
            binding={'command': command, 'allocation': allocation, 'operator_id': actor_id},
        )

    async def consume(self, tx, command, scope, allocation):
        local = self.customization.implementation is not None
        method = 'consume_execution_grant' if local else 'authorize_orders_execution_grant'
        permitted = await self.customization.read(
            method, StrictBool, tx, command, scope, allocation,
            binding={'command': command, 'scope_revision': scope.source_revision, 'allocation': allocation},
        )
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


class ReleaseSources:
    def __init__(self, source, recipients):
        self.source = source
        self.recipients = recipients

    async def current(self, tx, context, order_id):
        snapshot = await self.source.read(
            'release_current', Snapshot, tx, context, order_id,
            destination=await order_owner(tx, order_id) if self.source.implementation is None else None,
            binding={'context': context, 'order_id': order_id},
        )
        if (snapshot.subject_id != order_id or snapshot.organization_id != context.organization_id
                or snapshot.responsible_operator_id != context.actor_id):
            return snapshot.model_copy(update={'recipient_verified': False})
        recipient = await self.payout_recipient(tx, context, order_id)
        if recipient is None:
            return snapshot.model_copy(update={'recipient_verified': False})
        return self.bind_recipient(snapshot, recipient)

    async def recovery(self, tx, context, order_id, movement):
        snapshot = await self.source.read(
            'release_recovery', Snapshot, tx, context, order_id, movement,
            destination=await order_owner(tx, order_id) if self.source.implementation is None else None,
            binding={'context': context, 'order_id': order_id, 'movement': movement},
        )
        reserved = movement.destination
        verified = (
            snapshot.recipient_verified
            and (snapshot.recipient_id, snapshot.recipient_revision, snapshot.recipient_owner_id)
            == (reserved.id, reserved.revision, reserved.owner_id)
            and reserved.owner_id == (snapshot.organization_id or snapshot.seller_id)
            and reserved.organization_id == snapshot.organization_id
        )
        return snapshot.model_copy(update={'recipient_verified': verified})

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


def order_source(kind):
    if kind == 'sale':
        return 'trust'
    if kind in {'customization_job', 'service_job'}:
        return 'service-operations'
    raise ConnectionError('order_source_unavailable')


async def order_owner(tx, order_id):
    order = await lock_order(tx, UUID(str(order_id)))
    return order_source(order['order_kind'])


def compose(current_sources, custody_facts, transport=None):
    transport = transport if transport is not None else AuthorityTransport()
    jobs = JobSources(SourcePorts('catalog', transport, 'catalog'),
                      SourcePorts('service-operations', transport, 'service-operations'))
    custody = SourcePorts('custody', transport)
    trust = SourcePorts('trust', transport, 'trust')
    service = jobs.service
    provenance = SourcePorts('operation-provenance')

    async def read_custody(tx, context, order_id):
        binding = await command_binding(tx, order_id)
        if binding is None:
            raise ConnectionError('custody_binding_unavailable')
        policy = await retained_policy_revision(tx, order_id, decoded(binding['snapshot']))
        record = decoded(binding['body'])
        order_binding = {
            key: binding[key] for key in ('watch_id', 'watch_revision', 'quote_id', 'quote_revision',
                                          'buyer_id', 'seller_id', 'organization_id', 'order_kind')
        }
        order_binding['policy_revision'] = policy
        current = {key: record.get(key) for key in ('revision', 'custodian', 'state', 'receipt_id')} if record else None
        facts = await custody.read(
            'custody_current', custody_facts, tx, context, order_id,
            destination=order_source(binding['order_kind']),
            binding={'context': context, 'order_id': order_id, 'order': order_binding, 'custody': current},
        )
        route = binding['seller_type'] if binding['order_kind'] == 'sale' else 'job'
        if (facts.watch_id, facts.watch_revision, facts.quote_id, facts.quote_revision,
                facts.policy_revision, facts.buyer_id, facts.seller_id, facts.route) != (
            str(binding['watch_id']), binding['watch_revision'], str(binding['quote_id']),
            binding['quote_revision'], policy, str(binding['buyer_id']), str(binding['seller_id']), route,
        ) or (record is not None and facts.custodian != record['custodian']):
            raise ConnectionError('custody_binding_changed')
        return facts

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
        authority = await source.read(
            'money_policy', CurrentAuthority, tx, movement, binding={'movement': movement, 'money': economics},
        )
        if authority.money.model_dump(mode='json') != economics:
            raise ConnectionError('money_policy_economics_changed')
        if movement.kind == 'release' and await dispute_held(tx, movement.order_id):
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
        brand_job_current_reader=jobs,
        custody_current_reader=read_custody,
        refund_current_provider=RefundSources(SourcePorts('refund', transport, 'trust')),
        release_current_provider=ReleaseSources(
            SourcePorts('release', transport), SourcePorts('payout-recipients', transport, 'payout-recipients'),
        ),
        money_policy_reader=money_policy,
        dispute_hold_authority=dispute_hold_authority,
        operation_provenance_reader=verify_provenance if provenance.implementation else None,
    )
