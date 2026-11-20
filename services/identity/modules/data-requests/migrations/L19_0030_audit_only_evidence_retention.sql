-- Audit references remain on the request without retaining original evidence.
CREATE OR REPLACE FUNCTION identity_data_subject_has_hold(subject uuid, organization text)
RETURNS boolean LANGUAGE sql VOLATILE AS $$
    SELECT (organization IS NULL AND identity_data_active_possession_case(subject)) OR EXISTS (
        SELECT 1 FROM identity_data_requests r
        CROSS JOIN LATERAL (SELECT r.body::jsonb AS request) b
        WHERE r.scope=json_build_array(subject::text, subject::text, organization)::text
        AND b.request->>'kind'='delete'
        AND ((b.request->>'due_at')::timestamptz>clock_timestamp()
             OR EXISTS (SELECT 1 FROM jsonb_each(b.request->'domains') AS d(name,receipt)
                        WHERE jsonb_array_length(d.receipt->'reasons')>0
                          AND NOT coalesce(d.receipt->>'state'='retained'
                                           AND d.receipt->'reasons'='["audit"]'::jsonb, false))
             OR EXISTS (SELECT 1 FROM unnest(ARRAY['catalog','auction','pricing','orders','eligibility',
                                                   'service-operations','communications','trust']) AS d(name)
                        CROSS JOIN LATERAL (SELECT b.request->'domains'->d.name AS receipt) domain
                        WHERE coalesce(domain.receipt->>'state','') NOT IN ('deleted','redacted')
                          AND NOT coalesce(domain.receipt->>'state'='retained'
                                           AND domain.receipt->'reasons'='["audit"]'::jsonb, false)))
    );
$$;
