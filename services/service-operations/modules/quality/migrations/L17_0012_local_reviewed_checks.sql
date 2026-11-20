CREATE OR REPLACE FUNCTION public.quality_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public
AS $$
BEGIN
    -- The work table is installed by the later authorized-work module.
    RETURN QUERY
    -- Report retained review and current local work separately from Orders custody.
    SELECT receipt.operation_id, false, true,
           coalesce(reviewed.passed, false) AND NOT EXISTS (
               SELECT 1 FROM public.authorized_work_operations w
               WHERE w.subject = o.job AND w.organization = o.organization
                 AND w.actor = o.actor AND w.result->>'state' = 'recorded'
                 AND w.body->>'kind' = 'progress'
                 AND w.body->>'watch_id' = o.command->>'watch_id'
           ), false
    FROM public.quality_receipt_preservation_v1(operation_ids) receipt
    JOIN public.quality_operations o ON o.operation = receipt.operation_id::uuid
    LEFT JOIN public.quality_acknowledgement_preservation_v1(operation_ids) reviewed
        ON reviewed.operation_id = receipt.operation_id;
END;
$$;
