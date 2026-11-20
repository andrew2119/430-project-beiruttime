CREATE FUNCTION public.quality_receipt_preservation_v1(operation_ids text[])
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
      AND o.receipt->'custody_receipt_id' = to_jsonb(s.custody_receipt_id)
      AND o.receipt->'custody_revision' = to_jsonb(s.custody_revision)
      AND o.receipt->>'custody_order_id' = s.custody_order_id::text
      AND (o.receipt->>'custody_received_at')::timestamptz = s.custody_received_at
      AND s.checked_at <= (o.receipt->>'recorded_at')::timestamptz
      AND e.payload = jsonb_build_object(
          'schema_version', o.receipt->'schema_version', 'operation_id', o.operation,
          'job_id', o.job, 'revision', o.receipt->'revision', 'state', 'satisfactory');
$$;

CREATE OR REPLACE FUNCTION public.quality_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    SELECT p.operation_id, false, true, false, false
    FROM public.quality_receipt_preservation_v1(operation_ids) p;
$$;
