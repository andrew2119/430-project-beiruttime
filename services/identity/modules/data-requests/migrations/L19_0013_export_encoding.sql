ALTER TABLE identity_data_exports DROP CONSTRAINT identity_data_exports_content_check;
ALTER TABLE identity_data_exports ADD CONSTRAINT identity_data_exports_content_check
    CHECK (octet_length(content) <= 4 * ((25 * 1024 * 1024 + 2) / 3) + 4096);

-- Existing attachments may contain evidence that predates redaction.
UPDATE identity_data_requests r
SET body=jsonb_set(r.body::jsonb,'{export_expires_at}',to_jsonb(to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')))::text
FROM identity_data_exports e
WHERE e.operation_id=r.id AND e.content IS NOT NULL;

UPDATE identity_data_exports
SET content=NULL,removed_at=clock_timestamp()
WHERE content IS NOT NULL;

-- Keep receipt and command references while redacting already staged Identity evidence.
WITH replacement AS (
    SELECT convert_to('{"schema_version":"identity-self-service-export.v1","profile":null,"private_evidence":"redacted"}',
                      'UTF8') AS content
)
UPDATE identity_data_export_parts p
SET content=r.content,sha256=encode(sha256(r.content),'hex')
FROM replacement r
WHERE p.domain='identity';
