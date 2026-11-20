ALTER TABLE public.quality_verified_sources
    ADD COLUMN acknowledgement_digest bytea CHECK (octet_length(acknowledgement_digest) = 32);

ALTER FUNCTION public.quality_receipt_preservation_v1(text[])
    RENAME TO quality_receipt_bindings_v1;

CREATE FUNCTION public.quality_receipt_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    SELECT bindings.operation_id
    FROM public.quality_receipt_bindings_v1(operation_ids) bindings
    JOIN public.quality_operations o ON o.operation = bindings.operation_id::uuid
    JOIN public.quality_verified_sources s ON s.operation = o.operation
    WHERE s.acknowledgement_digest = sha256(convert_to(o.receipt::text, 'UTF8'));
$$;
