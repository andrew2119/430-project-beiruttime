CREATE TABLE quality_verified_sources (
    operation uuid PRIMARY KEY REFERENCES quality_operations(operation),
    source_revision bigint NOT NULL CHECK(source_revision > 0),
    custody_receipt_id uuid NOT NULL,
    custody_revision bigint NOT NULL CHECK(custody_revision > 0),
    checked_at timestamptz NOT NULL,
    custody_order_id uuid NOT NULL,
    custody_received_at timestamptz NOT NULL
);

CREATE FUNCTION quality_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public
AS $$
BEGIN
    RETURN QUERY
    -- Each returned row proves preservation of the checks performed at
    -- acknowledgement. The Orders database supplies the separate custody check.
    SELECT o.operation::text, false, true, true, false
    FROM public.quality_verified_sources s
    JOIN public.quality_operations o ON o.operation = s.operation
    JOIN public.quality_records r ON r.organization = o.organization AND r.job = o.job
        AND r.command = o.command AND r.receipt = o.receipt
    JOIN public.quality_outbox e ON e.operation = o.operation
        AND e.payload = jsonb_build_object(
            'schema_version', o.receipt->'schema_version', 'operation_id', o.operation,
            'job_id', o.job, 'revision', r.revision, 'state', 'satisfactory')
    JOIN public.authorized_work_jobs w ON w.subject = o.job AND w.organization = o.organization
        AND NOT w.paused AND to_jsonb(w.revision) = o.command->'work_revision'
    WHERE o.operation = ANY(operation_ids::uuid[])
        AND o.receipt->>'state' = 'satisfactory'
        AND o.receipt->>'operation_id' = o.operation::text
        AND o.receipt->'custody_receipt_id' = to_jsonb(s.custody_receipt_id)
        AND o.receipt->'custody_revision' = to_jsonb(s.custody_revision)
        AND o.receipt->>'custody_order_id' = s.custody_order_id::text
        AND (o.receipt->>'custody_received_at')::timestamptz = s.custody_received_at
        AND o.command->>'actor_id' = o.actor::text
        AND o.receipt->'revision' = to_jsonb(r.revision)
        AND o.command->>'job_id' = o.job::text
        AND o.command->>'organization_id' = o.organization::text
        AND s.custody_received_at <= (o.receipt->>'recorded_at')::timestamptz
        AND s.checked_at <= (o.receipt->>'recorded_at')::timestamptz
        AND jsonb_array_length(o.command->'lines') > 0
        AND NOT EXISTS (
            SELECT 1
            FROM jsonb_array_elements(o.command->'lines') AS quality(line)
            LEFT JOIN LATERAL (
                SELECT a.body->'observations' AS observations, x.operation AS outbox_operation
                FROM public.authorized_work_operations a
                LEFT JOIN public.authorized_work_outbox x ON x.operation = a.operation
                WHERE a.subject = w.subject AND a.organization = w.organization
                    AND a.result->>'state' = 'recorded' AND a.body->>'kind' = 'progress'
                    AND a.body->'line_ids' ? (quality.line->>'line_id')
                    AND a.body->'source_revision' = to_jsonb(s.source_revision)
                    AND a.body @> (o.command - ARRAY[
                        'schema_version', 'operation_id', 'actor_id', 'expected_revision',
                        'job_id', 'work_revision', 'lines'
                    ])
                ORDER BY (a.result->>'revision')::integer DESC, a.operation DESC
                LIMIT 1
            ) work ON true
            WHERE work.outbox_operation IS NULL
                OR (quality.line->'condition'->'satisfactory') IS DISTINCT FROM 'true'::jsonb
                OR (quality.line->'fit'->'satisfactory') IS DISTINCT FROM 'true'::jsonb
                OR (quality.line->'returned_parts'->'satisfactory') IS DISTINCT FROM 'true'::jsonb
                OR EXISTS (
                    SELECT 1 FROM jsonb_array_elements(quality.line->'tests') AS checks(test)
                    WHERE test->'satisfactory' IS DISTINCT FROM 'true'::jsonb
                )
                OR NOT EXISTS (
                SELECT 1
                FROM jsonb_array_elements(work.observations) AS observed(line)
                WHERE observed.line->>'line_id' = quality.line->>'line_id'
                    AND observed.line->>'fit' = quality.line->'fit'->>'actual'
                    AND observed.line->>'returned_parts' = quality.line->'returned_parts'->>'actual'
                    AND observed.line->'tests' = (
                        SELECT jsonb_object_agg(test->>'key', test->'actual')
                        FROM jsonb_array_elements(quality.line->'tests') AS checks(test)
                    )
            )
        );
END;
$$;
