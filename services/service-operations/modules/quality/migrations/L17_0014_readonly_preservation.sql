CREATE OR REPLACE FUNCTION public.quality_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    SELECT * FROM public.quality_local_checks_v1(operation_ids)
$$;

CREATE FUNCTION public.quality_preservation_v1(operation_ids text[], orders_bindings jsonb)
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    SELECT local.operation_id, local.current_checks_preserved AND verified.ready,
           local.actual_receipt_preserved, local.current_checks_preserved AND verified.ready,
           verified.custody
    FROM public.quality_local_checks_v1(operation_ids) local
    JOIN public.quality_operations o ON o.operation = local.operation_id::uuid
    JOIN public.quality_verified_sources s ON s.operation = o.operation
    LEFT JOIN jsonb_to_recordset(orders_bindings) AS restored(
        operation uuid, command_digest text, source_revision bigint, order_id uuid,
        receipt_id uuid, receipt_revision bigint, received_at timestamptz,
        organization uuid, watch_id uuid, order_kind text, quote_id uuid,
        quote_revision bigint, order_ready boolean, authority_current boolean
    )
        ON restored.operation = o.operation
        AND restored.command_digest = encode(sha256(convert_to(o.command::text, 'UTF8')), 'hex')
        AND restored.source_revision = s.source_revision
        AND restored.order_id = s.custody_order_id
        AND restored.receipt_id = s.custody_receipt_id
        AND restored.receipt_revision = s.custody_revision
        AND restored.received_at = s.custody_received_at
        AND restored.organization = o.organization
        AND restored.watch_id::text = o.command->>'watch_id'
    CROSS JOIN LATERAL (
        SELECT restored.operation IS NOT NULL AS custody,
               coalesce(restored.authority_current AND restored.order_ready
                   AND restored.order_kind IN ('service_job', 'customization_job')
                   AND restored.quote_id::text = o.command->>'quote_id'
                   AND to_jsonb(restored.quote_revision) = o.command->'quote_revision',
                   false) AS ready
    ) verified
$$;
