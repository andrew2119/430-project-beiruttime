CREATE OR REPLACE FUNCTION public.quality_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    -- This database can attest only to the retained acknowledgement.
    -- Current checks and custody require the restored Orders snapshot.
    SELECT receipt.operation_id, false, true, false, false
    FROM public.quality_receipt_preservation_v1(operation_ids) receipt;
$$;
