CREATE OR REPLACE FUNCTION identity_data_subject_has_hold(subject uuid, organization text)
RETURNS boolean LANGUAGE sql VOLATILE AS $$
    SELECT (organization IS NULL AND identity_data_active_possession_case(subject)) OR EXISTS (
        SELECT 1 FROM identity_data_requests r
        CROSS JOIN LATERAL (SELECT r.body::jsonb AS request) b
        WHERE r.scope=json_build_array(subject::text, subject::text, organization)::text
        AND b.request->>'kind'='delete'
        AND ((b.request->>'due_at')::timestamptz>clock_timestamp()
             OR EXISTS (SELECT 1 FROM jsonb_each(b.request->'domains') AS d(name,receipt)
                        WHERE jsonb_array_length(CASE WHEN organization IS NOT NULL AND d.name='identity'
                            THEN (d.receipt->'reasons') - 'audit'
                            ELSE d.receipt->'reasons' END)>0)
             OR EXISTS (SELECT 1 FROM unnest(ARRAY['catalog','auction','pricing','orders','eligibility',
                                                   'service-operations','communications','trust']) AS d(name)
                        WHERE coalesce(b.request->'domains'->d.name->>'state','')
                            NOT IN ('deleted','redacted')))
    );
$$;

-- Recheck earlier acknowledgements while preserving their receipt and command history.
WITH reopened AS (
    UPDATE identity_data_requests r
    SET source_recheck_at=now(),
        body=(r.body::jsonb || jsonb_build_object(
            'revision',(r.body::jsonb->>'revision')::bigint+1,
            'state','partial','pending_reason','domain_acknowledgements',
            'next_action','retry_domain','next_actor','operator',
            'domains',jsonb_set(r.body::jsonb->'domains','{identity,state}','"failed"')
        ))::text
    WHERE r.body::jsonb->>'kind'='delete'
      AND r.body::jsonb#>>'{domains,identity,state}'='deleted'
      AND EXISTS (
          SELECT 1 FROM l02_memberships m
          WHERE m.subject_id=(r.body::jsonb->>'subject_id')::uuid
            AND m.business_id=(r.body::jsonb->>'organization_id')::uuid
      )
    RETURNING r.id, (r.body::jsonb#>>'{domains,identity,expected_revision}')::integer AS command_revision
)
INSERT INTO identity_data_outbox(id,operation,domain,command_revision)
SELECT id || ':identity',id,'identity',command_revision FROM reopened
ON CONFLICT (id) DO NOTHING;

CREATE INDEX identity_data_part_removals_expiry
ON identity_data_part_removals (((removed_at AT TIME ZONE 'UTC') + interval '1 year'),operation_id,domain);
