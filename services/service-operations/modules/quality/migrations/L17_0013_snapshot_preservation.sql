ALTER FUNCTION public.quality_preservation_v1(text[])
    RENAME TO quality_local_checks_v1;

CREATE FUNCTION public.quality_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF to_regclass('pg_temp.quality_orders_snapshot_v1') IS NULL THEN
        RETURN QUERY SELECT * FROM public.quality_local_checks_v1(operation_ids);
        RETURN;
    END IF;

    RETURN QUERY EXECUTE $read$
        SELECT local.operation_id, local.current_checks_preserved AND verified.ready,
               local.actual_receipt_preserved, local.current_checks_preserved AND verified.ready,
               verified.custody
        FROM public.quality_local_checks_v1($1) local
        JOIN public.quality_operations o ON o.operation = local.operation_id::uuid
        JOIN public.quality_verified_sources s ON s.operation = o.operation
        LEFT JOIN pg_temp.quality_orders_snapshot_v1 restored
            ON restored.operation = o.operation
            AND restored.command_digest = sha256(convert_to(o.command::text, 'UTF8'))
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
    $read$ USING operation_ids;
END;
$$;
