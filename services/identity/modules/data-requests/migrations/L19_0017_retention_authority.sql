CREATE FUNCTION identity_data_subject_has_hold(subject uuid, organization text)
RETURNS boolean LANGUAGE sql VOLATILE AS $$
    SELECT (organization IS NULL AND EXISTS (
        SELECT 1 FROM identity_data_possession_reviews r
        JOIN identity_l19_possession_photos f ON f.id=r.photo_id
        WHERE f.subject_id=subject AND r.final_review_at IS NOT NULL AND r.active_case
    )) OR EXISTS (
        SELECT 1 FROM identity_data_requests r
        CROSS JOIN LATERAL (SELECT r.body::jsonb AS request) b
        WHERE r.scope=json_build_array(subject::text, subject::text, organization)::text
        AND b.request->>'kind'='delete'
        AND ((b.request->>'due_at')::timestamptz>clock_timestamp()
             OR EXISTS (SELECT 1 FROM jsonb_each(b.request->'domains') AS d(name,receipt)
                        WHERE jsonb_array_length(d.receipt->'reasons')>0)
             OR EXISTS (SELECT 1 FROM unnest(ARRAY['catalog','auction','pricing','orders','eligibility',
                                                   'service-operations','communications','trust']) AS d(name)
                        WHERE coalesce(b.request->'domains'->d.name->>'state','')
                            NOT IN ('deleted','redacted')))
    );
$$;

CREATE FUNCTION identity_data_object_has_hold(object_source text, object_key uuid, digest text)
RETURNS boolean LANGUAGE sql VOLATILE AS $$
    SELECT EXISTS (
        SELECT 1 FROM identity_data_source_authority a
        WHERE a.source=object_source AND a.object_id=object_key AND a.body::jsonb->>'sha256'=digest
        AND a.body::jsonb->>'decision'='retain'
        AND (a.body::jsonb->>'expires_at')::timestamptz>clock_timestamp()
    );
$$;

-- Recheck older personal deletions that acknowledged only evidence removal.
-- Preserve the original inbox receipt and command reference.
WITH reopened AS (
    UPDATE identity_data_requests
    SET source_recheck_at=now(),
        body=(body::jsonb || jsonb_build_object(
            'revision',(body::jsonb->>'revision')::bigint+1,
            'state','partial','pending_reason','domain_acknowledgements',
            'next_action','retry_domain','next_actor','operator',
            'domains',jsonb_set(body::jsonb->'domains','{identity,state}','"failed"')
        ))::text
    WHERE body::jsonb->>'kind'='delete' AND body::jsonb->>'organization_id' IS NULL
      AND body::jsonb#>>'{domains,identity,state}'='deleted'
    RETURNING id
)
INSERT INTO identity_data_outbox(id,operation,domain,command_revision)
SELECT id || ':identity',id,'identity',1 FROM reopened
ON CONFLICT (id) DO NOTHING;
