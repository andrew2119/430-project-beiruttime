-- Immediately close legacy exports where the date of profile redaction is unknown.
WITH retired AS (
    UPDATE identity_data_requests r
    SET body=(r.body::jsonb || jsonb_build_object(
        'export_expires_at',replace(
            to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
            '.000000Z','Z'),
        'revision',(r.body::jsonb->>'revision')::bigint+1
    ))::text
    FROM identity_accounts a
    WHERE r.body::jsonb->>'kind'='export' AND r.body::jsonb->>'organization_id' IS NULL
      AND r.body::jsonb->>'subject_id'=a.id::text AND a.email='redacted:' || a.id::text
      AND ((r.body::jsonb->>'export_expires_at')::timestamptz IS NULL
           OR (r.body::jsonb->>'export_expires_at')::timestamptz>statement_timestamp())
    RETURNING r.id
)
UPDATE identity_data_export_parts p SET expires_at=statement_timestamp()
FROM retired WHERE p.operation_id=retired.id AND p.expires_at>statement_timestamp();
