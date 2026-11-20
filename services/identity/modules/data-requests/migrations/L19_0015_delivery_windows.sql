-- Preserve pending export parts through the original request deadline.
ALTER TABLE identity_data_export_parts ALTER COLUMN expires_at DROP DEFAULT;
UPDATE identity_data_export_parts p
SET expires_at=(r.body::jsonb->>'due_at')::timestamptz
FROM identity_data_requests r
WHERE r.id=p.operation_id;

-- Reopen failed remote deliveries under their original IDs and attempt budgets.
WITH reopened AS (
    UPDATE outbox o SET delivered_at=NULL
    FROM identity_data_outbox c
    JOIN identity_data_requests r ON r.id=c.operation
    WHERE c.domain<>'identity'
      AND o.envelope->>'type'='data-requests.command.v1'
      AND o.destination='data-request:' || c.domain
      AND o.envelope->'data'->>'command_id'=c.id
      AND r.body::jsonb->'domains'->c.domain->>'state'='failed'
    RETURNING c.id, o.attempts
)
UPDATE identity_data_outbox c SET attempts=reopened.attempts
FROM reopened WHERE c.id=reopened.id;
