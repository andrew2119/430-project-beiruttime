ALTER FUNCTION public.quality_preservation_v1(text[]) RENAME TO quality_local_preservation_v1;

CREATE TABLE quality_reviewed_checks (
    operation uuid PRIMARY KEY REFERENCES quality_verified_sources(operation),
    authority jsonb NOT NULL
);

CREATE FUNCTION public.quality_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    SELECT p.operation_id, checks.valid AND custody.valid, p.actual_receipt_preserved,
           checks.valid, custody.valid
    FROM public.quality_local_preservation_v1(operation_ids) p
    JOIN public.quality_operations o ON o.operation = p.operation_id::uuid
    JOIN public.quality_verified_sources s ON s.operation = o.operation
    LEFT JOIN public.quality_reviewed_checks c ON c.operation = o.operation
    CROSS JOIN LATERAL (
        SELECT coalesce(
            c.authority @> jsonb_build_object(
                'custody_current', true, 'custody_receipt_id', s.custody_receipt_id,
                'custody_revision', s.custody_revision, 'custody_order_id', s.custody_order_id)
            AND (c.authority->>'custody_received_at')::timestamptz = s.custody_received_at,
            false) AS valid
    ) custody
    CROSS JOIN LATERAL (
        SELECT coalesce(
            c.authority @> (o.command - ARRAY['schema_version','operation_id','expected_revision','lines'])
            AND c.authority @> jsonb_build_object(
                'source_revision', s.source_revision, 'payment_held', true,
                'commitment_current', true, 'incident_open', false, 'accepted_current', true,
                'qualified', true, 'assessor_qualified', true, 'approver_qualified', true,
                'permitted', true, 'quality_reviewer_id', o.actor)
            AND (c.authority->>'checked_at')::timestamptz = s.checked_at
            AND (o.receipt->>'recorded_at')::timestamptz < (c.authority->>'valid_until')::timestamptz
            AND c.authority->>'assessor_id' <> c.authority->>'approver_id'
            AND o.actor::text NOT IN (c.authority->>'assessor_id', c.authority->>'approver_id')
            AND NOT (c.authority->'performer_ids' ? o.actor::text)
            AND c.authority->'required_tests' = (
                SELECT jsonb_object_agg(line->>'line_id', (
                    SELECT jsonb_agg(test->>'key' ORDER BY (test->>'key') COLLATE "C")
                    FROM jsonb_array_elements(line->'tests') AS tests(test)
                ))
                FROM jsonb_array_elements(o.command->'lines') AS lines(line)
            )
            AND NOT EXISTS (
                SELECT 1 FROM public.quality_followups f
                WHERE f.operation = o.operation AND f.resolved_at IS NULL
            ), false) AS valid
    ) checks;
$$;
