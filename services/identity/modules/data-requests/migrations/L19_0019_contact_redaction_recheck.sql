-- Recheck personal deletions that acknowledged redaction while retaining contact data.
WITH reopened AS (
UPDATE identity_data_requests r
SET source_recheck_at=now(),
    body=(r.body::jsonb || jsonb_build_object(
        'revision',(r.body::jsonb->>'revision')::bigint+1,
        'state','partial','pending_reason','domain_acknowledgements',
        'next_action','retry_domain','next_actor','operator',
        'domains',jsonb_set(r.body::jsonb->'domains','{identity,state}','"failed"')
    ))::text
FROM identity_accounts a
WHERE r.body::jsonb->>'subject_id'=a.id::text
  AND r.body::jsonb->>'kind'='delete' AND r.body::jsonb->>'organization_id' IS NULL
  AND r.body::jsonb#>>'{domains,identity,state}'='redacted'
  AND (EXISTS (SELECT 1 FROM l02_contacts c WHERE c.subject_id=a.id
               AND (c.email IS NOT NULL OR c.phone IS NOT NULL
                    OR c.email_verified_at IS NOT NULL OR c.phone_verified_at IS NOT NULL
                    OR c.email_sample OR c.phone_sample))
       OR EXISTS (SELECT 1 FROM l02_contact_challenges c WHERE c.subject_id=a.id)
       OR EXISTS (SELECT 1 FROM identity_reauth_proofs p
                  WHERE p.subject_id=a.id AND p.purpose='contact-change')
       OR EXISTS (SELECT 1 FROM l02_contact_operations o WHERE o.subject_id=a.id
                  AND (o.result->>'email' IS NOT NULL OR o.result->>'phone' IS NOT NULL))
       OR EXISTS (SELECT 1 FROM outbox o WHERE o.envelope->>'type'='identity.contact-challenge.v1'
                  AND o.envelope->>'source'='identity' AND o.envelope->>'subject'=a.id::text))
RETURNING r.id, (r.body::jsonb#>>'{domains,identity,expected_revision}')::integer AS command_revision
)
INSERT INTO identity_data_outbox(id,operation,domain,command_revision)
SELECT id || ':identity',id,'identity',command_revision FROM reopened
ON CONFLICT (id) DO NOTHING;
