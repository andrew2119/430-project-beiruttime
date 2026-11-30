"""Carry the original paid assessment and physical custody to one repair order."""

from uuid import UUID

from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from pydantic import Field, StrictInt
from typing import Literal

from .assessment_return import CONFIRMED_PAYMENT_ORIGIN
from .maintenance_assessment import AssessmentOffer, Confirmation
from .orders_kernel import decoded, dispute_held, lock_order
from .service_work import active_hold


class Carry(Contract):
    eligible: Literal[True]
    assessor_id: UUID
    assessment_order_id: UUID
    assessment_receipt_id: UUID
    assessment_receipt_revision: StrictInt = Field(ge=1)
    assessment_watch_revision: StrictInt = Field(ge=1)
    assessment_incident_revision: StrictInt = Field(ge=0)
    assessment_fee_minor: StrictInt = Field(gt=0)
    assessment_offer_id: UUID
    assessment_offer_revision: StrictInt = Field(ge=1)
    assessment_policy_revision: StrictInt = Field(ge=1)
    repair_collection_minor: StrictInt = Field(gt=0)
    assessment_fee_in_repair_collection: Literal[False]


async def predecessor(tx, binding):
    if binding.order_kind != 'service_job':
        return None
    order_id = await tx.fetchval('SELECT order_id FROM l24_maintenance_assessments WHERE request_id=$1', binding.request_id)
    return await lock_order(tx, order_id) if order_id else None


async def authority_binding(tx, binding, watch, previous):
    if previous is None:
        return None
    if ((previous['buyer_id'], previous['organization_id'], previous['watch_id']) !=
            (binding.buyer_id, binding.organization_id, binding.watch_id)
            or previous['commitment_successor_id'] is not None
            or previous.get('buyer_returned_at') is not None
            or (watch['source_id'], watch['status']) != (previous['id'], 'reserved')):
        raise PublicError('assessment_predecessor_changed', 'The exact assessment is required.', status=409)
    if previous['state']!='paid_held':
        raise PublicError('assessment_payment_required','The original assessment payment must be confirmed.',status=409)
    row = await tx.fetchrow(f'''SELECT assessment.request_id,assessment.request_revision,assessment.brand_id,assessment.command,
        assessment.reservation_input_watch_revision,
        r.receipt_id,r.receipt_revision,r.received_by,r.received_at,r.watch_revision,r.incident_revision,
        p.id AS posting_id,p.attempt_id,p.posted_at,cb.event_id AS confirmation_event_id,
        ap.confirmation,q.quote_id,q.quote_revision,q.snapshot
        FROM l24_maintenance_assessments assessment
        JOIN l24_maintenance_assessment_receipts r ON r.order_id=assessment.order_id
        JOIN l24_assessment_checkout_approvals ap ON ap.order_id=assessment.order_id AND ap.receipt_id=r.receipt_id
        JOIN l13_order_quotes q ON q.order_id=assessment.order_id
        LEFT JOIN l13_journal_groups p ON p.order_id=assessment.order_id
        LEFT JOIN l13_payment_origins origin ON origin.posting_id=p.id
        LEFT JOIN l13_payment_attempts a ON a.id=p.attempt_id AND a.order_id=p.order_id AND a.buyer_id=$2
            AND a.total_minor=p.total_minor AND p.total_minor=$3 AND a.currency=p.currency
            AND p.currency='USD' AND p.simulated IS TRUE AND a.quote_id=q.quote_id AND a.quote_revision=q.quote_revision
        LEFT JOIN {CONFIRMED_PAYMENT_ORIGIN}
        WHERE assessment.order_id=$1
          AND NOT EXISTS(SELECT 1 FROM l24_assessment_handoffs h WHERE h.order_id=assessment.order_id)
          AND NOT EXISTS(SELECT 1 FROM l24_unrepaired_returns u WHERE u.assessment_order_id=assessment.order_id)
          AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations_active x WHERE x.order_id=assessment.order_id)
          AND NOT EXISTS(SELECT 1 FROM l13_money_operations m WHERE m.order_id=assessment.order_id
                         AND m.kind IN ('refund','release') AND m.state<>'declined')''',
        previous['id'],previous['buyer_id'],previous['total_minor'])
    if (not row or row['watch_revision'] != watch['revision'] or row['request_revision'] != binding.request_revision
            or row['request_id'] != binding.request_id or previous['currency']!='USD'
            or await dispute_held(tx, previous['id']) or await active_hold(tx, previous['id'])):
        raise PublicError('assessment_custody_unavailable', 'Assessment custody must remain current.', status=409)
    confirmation = Confirmation.model_validate(decoded(row['confirmation']))
    if (confirmation.state != 'confirmed' or (confirmation.request_id, confirmation.order_id, confirmation.watch_id,
            confirmation.custody_receipt_id, confirmation.custody_receipt_revision, confirmation.watch_revision,
            confirmation.incident_revision,confirmation.request_revision,confirmation.organization_id) != (
            binding.request_id,previous['id'],binding.watch_id,row['receipt_id'],row['receipt_revision'],
            row['watch_revision'],row['incident_revision'],row['request_revision'],binding.organization_id)
            or confirmation.recorded_at<row['received_at']):
        raise PublicError('assessment_confirmation_changed', 'The original confirmed receipt is required.', status=409)
    custody = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(previous['id'])))
    if custody:
        raise PublicError('assessment_custody_changed', 'Assessment custody requires reconciliation.', status=409)
    snapshot = decoded(row['snapshot'])
    accepted = AssessmentOffer.model_validate(snapshot.get('assessment_fee_acceptance'))
    if ((accepted.request_id,accepted.request_revision,accepted.buyer_id,accepted.organization_id,
            accepted.offer_id,accepted.offer_revision,accepted.policy_revision,accepted.amount_minor) != (
            row['request_id'],row['request_revision'],binding.buyer_id,binding.organization_id,
            row['quote_id'],row['quote_revision'],snapshot.get('policy_revision'),previous['total_minor'])
            or accepted.offer_id!=previous['quote_id']
            or str(accepted.operation_id)!=decoded(row['command']).get('fee_acceptance_operation_id')):
        raise PermissionError('assessment_fee_generation_changed')
    posting = row['posting_id']
    if posting is None or row['confirmation_event_id'] is None or row['posted_at']<row['received_at']:
        raise PublicError('assessment_payment_required','The original assessment payment must be confirmed.',status=409)
    fee = {'assessment_order_id': previous['id'], 'assessment_receipt_id': row['receipt_id'],
           'assessment_receipt_revision': row['receipt_revision'], 'assessment_watch_revision': row['watch_revision'],
           'assessment_incident_revision': row['incident_revision'], 'assessment_fee_minor': accepted.amount_minor,
           'assessment_offer_id': previous['quote_id'], 'assessment_offer_revision': row['quote_revision'],
           'assessment_policy_revision': snapshot['policy_revision']}
    return fee | {'assessor_id': row['received_by'], 'assessment_posting_id': posting,
                  'repair_watch_revision': watch['revision'] + 1}


async def record_transition(tx, binding, fact):
    if 'assessment_duty_id' in fact or not isinstance(fact.get('assessment_posting_id'),UUID):
        raise PublicError('assessment_payment_required','The original assessment payment must be confirmed.',status=409)
    names = ('assessment_order_id','assessment_receipt_id','assessment_posting_id','assessment_watch_revision',
             'assessment_incident_revision','repair_watch_revision','assessor_id','assessment_fee_minor',
             'assessment_offer_id','assessment_offer_revision','assessment_policy_revision')
    await tx.execute('''INSERT INTO l24_assessment_repair_transitions(assessment_order_id,repair_order_id,
        assessment_receipt_id,assessment_posting_id,assessment_watch_revision,assessment_incident_revision,
        repair_watch_revision,custodian_id,assessment_fee_minor,assessment_offer_id,assessment_offer_revision,
        assessment_policy_revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)''',
        fact[names[0]], binding.order_id, *(fact[name] for name in names[1:]))
