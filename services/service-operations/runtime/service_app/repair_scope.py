"""Check the retained repair acceptance against its received and diagnosed case."""
import json

from .received_case import retained_scope_submission


async def repair_scope_current(tx, binding, source_revision, scope, line_ids, *, lock=False):
    if lock:
        # Acceptance writes take these locks in the same order.
        for table, key in (('service_diagnoses', 'case_id'),
                           ('technical_intakes', 'id'), ('service_case_scopes', 'case_id')):
            if not await tx.fetchval(f'SELECT 1 FROM {table} WHERE {key}=$1 FOR SHARE', scope.case_id):
                return False
    matches = await tx.fetchval("""
        SELECT EXISTS (
            SELECT 1 FROM service_case_scopes s
            JOIN service_case_scope_operations a
                ON a.operation_id::text=s.body->>'operation_id'
                AND a.actor_id=s.buyer_id
                AND a.receipt @> jsonb_build_object(
                    'operation_id', a.operation_id, 'state', 'accepted', 'revision', s.revision)
                AND s.body @> a.receipt
                AND s.body @> a.command
            JOIN service_diagnoses d
                ON d.case_id=s.case_id AND d.request_id=s.request_id
                AND d.organization_id=s.organization_id AND d.watch_id=$4
                AND s.body->>'assessment_id'=d.assessment_id::text
                AND s.body->'assessment_revision'=to_jsonb(d.revision)
            JOIN service_diagnosis_operations o
                ON o.operation_id::text=d.body->>'operation_id'
                AND o.organization_id=d.organization_id
                AND o.actor_id::text=d.body->>'actor_id'
                AND o.receipt=d.body AND o.receipt @> o.command
            JOIN technical_intakes i
                ON i.id=d.case_id AND i.organization_id=d.organization_id
                AND i.order_id::text=d.body->>'order_id' AND i.state='received'
                AND to_jsonb(i.revision)=d.body->'intake_revision'
                AND i.custody_receipt_id::text=d.body->>'receipt_id'
                AND to_jsonb(i.custody_revision)=d.body->'receipt_revision'
                AND i.received_at IS NOT NULL
                AND COALESCE((d.body->>'intake_received_at')::timestamptz, i.received_at) = i.received_at
                AND i.private_record @> '{"currency":"USD","diagnostic_opening_permission":true,
                    "fee_acknowledged":true,"no_polish_acknowledged":true}'::jsonb
            WHERE s.case_id=$1 AND s.organization_id=$2 AND s.buyer_id=$3
                AND s.revision=$5 AND d.revision=$6 AND d.assessment_id=$8 AND s.body @> $7::jsonb
                AND d.body @> jsonb_build_object('status','diagnosed', 'buyer_id',s.buyer_id)
                AND s.body->'accepted_line_ids' @> $9::jsonb
                AND s.body->'accepted_line_ids' <@ $9::jsonb
        )""", scope.case_id, binding.organization_id, scope.buyer_id, binding.watch_id,
        binding.scope_revision, source_revision, json.dumps(binding.model_dump(mode='json', include={
            'watch_id', 'quote_id', 'quote_revision', 'policy_revision',
        })), scope.assessment_id, json.dumps(sorted(map(str, line_ids))))
    return matches and await retained_scope_submission(tx, scope.case_id, lock=lock)
