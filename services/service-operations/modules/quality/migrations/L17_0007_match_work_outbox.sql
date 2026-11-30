ALTER FUNCTION public.quality_local_preservation_v1(text[])
    RENAME TO quality_retained_observations_v1;

CREATE FUNCTION public.quality_local_preservation_v1(operation_ids text[])
RETURNS TABLE(operation_id text, passed boolean, actual_receipt_preserved boolean,
              current_checks_preserved boolean, custody_preserved boolean)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public
AS $$
BEGIN
    RETURN QUERY
    SELECT p.*
    FROM public.quality_retained_observations_v1(operation_ids) p
    JOIN public.quality_operations o ON o.operation = p.operation_id::uuid
    JOIN public.quality_verified_sources s ON s.operation = o.operation
    WHERE NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(o.command->'lines') AS quality(line)
        LEFT JOIN LATERAL (
            SELECT a.operation, a.subject, a.result
            FROM public.authorized_work_operations a
            WHERE a.subject = o.job AND a.organization = o.organization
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
        WHERE NOT EXISTS (
            SELECT 1 FROM public.authorized_work_outbox e
            WHERE e.operation = work.operation
              AND e.payload = jsonb_build_object(
                  'operation_id', work.operation, 'subject_id', work.subject,
                  'revision', work.result->'revision', 'state', 'recorded')
        )
    );
END;
$$;
