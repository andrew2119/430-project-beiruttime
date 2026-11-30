"""Match a persisted authenticated receipt to an exact locked physical claim."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from bt_contracts_core.models import Contract
from pydantic import AwareDatetime, Field, StrictInt

from .customization_return import PhysicalCondition
from .orders_kernel import decoded


class HandoffAttestation(Contract):
    operation_id: str = Field(min_length=1, max_length=100)
    order_id: UUID
    watch_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    custody_revision: StrictInt = Field(ge=0)
    action: Literal['job_intake','buyer_receipt','return_receipt']
    signer_id: UUID
    recipient_id: UUID
    proof_sha256: str = Field(pattern=r'^[a-f0-9]{64}$')
    received_at: AwareDatetime


async def read_handoff(tx, order_id, watch_id, operation_id):
    row = await tx.fetchval('''SELECT attestation FROM l24_service_handoff_attestations
        WHERE operation_id=$1 AND order_id=$2 AND watch_id=$3''', operation_id, UUID(str(order_id)), UUID(str(watch_id)))
    if row is None:
        return None
    return HandoffAttestation.model_validate(decoded(row))


async def custody_attestation(tx, order_id, watch_id, context, handoff):
    if (handoff is None or handoff.get('action') not in ('job_intake','buyer_receipt','return_receipt')
            or not isinstance(handoff.get('operation_id'), str) or not handoff.get('proof_digest')):
        return None
    proof = await read_handoff(tx, order_id, watch_id, handoff['operation_id'])
    if proof is None:
        return None
    if ((proof.action, proof.watch_revision, proof.custody_revision, proof.proof_sha256, str(proof.signer_id)) != (
         handoff['action'], handoff['watch_revision'], handoff['expected_revision'], handoff['proof_digest'], str(context.actor_id),
    ) or (handoff.get('receipt_claim') or {}).get('recipient') != str(proof.recipient_id)):
        return None
    return proof


class PhysicalEvidence(Contract):
    evidence_id: UUID
    operation_id: UUID
    kind: Literal['outside_intake','assessment_receipt','unrepaired_handback']
    request_id: UUID
    request_revision: StrictInt = Field(ge=1)
    order_id: UUID | None
    watch_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    buyer_id: UUID
    organization_id: UUID
    received_at: AwareDatetime
    observation: str = Field(min_length=3, max_length=2000, repr=False)
    physical_condition: PhysicalCondition | None = None


async def evidence(tx, evidence_id, **expected):
    row = await tx.fetchrow('SELECT evidence,signer_id FROM l24_service_watch_evidence WHERE evidence_id=$1 FOR SHARE', evidence_id)
    if row is None:
        raise PermissionError('physical_evidence_required')
    stored = decoded(row['evidence'])
    instant = expected.pop('received_at', None)
    if instant is not None and datetime.fromisoformat(stored['received_at']) != instant:
        raise PermissionError('physical_evidence_changed')
    normalized = {key: str(value) if isinstance(value, UUID) else value for key, value in expected.items()}
    if any(key not in stored or stored[key] != value for key, value in normalized.items()):
        raise PermissionError('physical_evidence_changed')
    return stored
