CREATE OR REPLACE FUNCTION public.quality_receipt_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    SELECT o.operation::text
    FROM public.quality_operations o
    JOIN public.quality_verified_sources s ON s.operation = o.operation
    JOIN public.quality_outbox e ON e.operation = o.operation
    WHERE o.operation = ANY(operation_ids::uuid[])
      AND o.receipt->>'state' = 'satisfactory'
      AND o.receipt->>'operation_id' = o.operation::text
      AND o.receipt->>'job_id' = o.job::text
      AND o.command->>'job_id' = o.job::text
      AND o.command->>'actor_id' = o.actor::text
      AND o.command->>'organization_id' = o.organization::text
      AND o.command->>'operation_id' = o.operation::text
      AND jsonb_typeof(o.receipt->'lines') = 'array'
      AND o.receipt->'lines' = o.command->'lines'
      AND o.receipt @> jsonb_build_object(
          'schema_version', 'quality.v1', 'subject_id', o.job,
          'revision', CASE WHEN jsonb_typeof(o.command->'expected_revision') = 'number'
                           THEN (o.command->>'expected_revision')::numeric + 1 END,
          'pending_reason', NULL, 'next_actor', 'business', 'next_review_at', NULL)
      AND NOT EXISTS (
          SELECT 1
          FROM unnest(ARRAY['actor_id','organization_id','watch_id','quote_id',
                            'expected_revision','quote_revision','policy_revision',
                            'scope_revision','work_revision','assignment_revision']) AS binding(field)
          WHERE o.command->binding.field IS NULL
             OR o.command->binding.field = 'null'::jsonb
             OR o.receipt->binding.field IS DISTINCT FROM o.command->binding.field
      )
      AND o.receipt->'custody_receipt_id' = to_jsonb(s.custody_receipt_id)
      AND o.receipt->'custody_revision' = to_jsonb(s.custody_revision)
      AND o.receipt->>'custody_order_id' = s.custody_order_id::text
      AND (o.receipt->>'custody_received_at')::timestamptz = s.custody_received_at
      AND s.checked_at <= (o.receipt->>'recorded_at')::timestamptz
      AND e.payload = jsonb_build_object(
          'schema_version', o.receipt->'schema_version', 'operation_id', o.operation,
          'job_id', o.job, 'revision', o.receipt->'revision', 'state', 'satisfactory');
$$;

ALTER FUNCTION public.quality_acknowledgement_preservation_v1(text[])
    RENAME TO quality_reviewed_checks_v1;

CREATE FUNCTION public.quality_acknowledgement_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    SELECT checks.*
    FROM public.quality_receipt_preservation_v1(operation_ids) receipt
    JOIN public.quality_reviewed_checks_v1(operation_ids) checks USING (operation_id);
$$;
