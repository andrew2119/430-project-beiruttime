CREATE OR REPLACE FUNCTION public.quality_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    SELECT p.operation_id, p.passed, p.actual_receipt_preserved,
           p.current_checks_preserved, p.custody_preserved
    FROM public.quality_acknowledgement_preservation_v1(operation_ids) p;
$$;
