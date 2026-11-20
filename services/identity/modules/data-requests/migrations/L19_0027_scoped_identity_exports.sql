-- Completed attachments cannot be revised under an existing export reference.
-- Expire them and let the existing cleanup record the byte removal.
UPDATE identity_data_requests r
SET body=(r.body::jsonb || jsonb_build_object(
    'export_expires_at',replace(
        to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        '.000000Z','Z'),
    'revision',(r.body::jsonb->>'revision')::bigint+1
))::text
FROM identity_data_exports e
WHERE e.operation_id=r.id AND e.content IS NOT NULL
  AND (r.body::jsonb->>'export_expires_at')::timestamptz>statement_timestamp();
