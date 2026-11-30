-- Retire attachments whose current receipts no longer confirm completion.
UPDATE identity_data_requests
SET body=(body::jsonb || jsonb_build_object(
    'export_available',false,
    'export_expires_at',identity_data_request_stamp(least((body::jsonb->>'export_expires_at')::timestamptz,
        statement_timestamp())),
    'revision',(body::jsonb->>'revision')::bigint+1
))::text
WHERE body::jsonb->>'kind'='export'
  AND body::jsonb->>'state'<>'complete'
  AND body::jsonb->>'export_available'='true';
