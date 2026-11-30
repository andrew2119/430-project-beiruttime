ALTER TABLE identity_data_source_authority ADD COLUMN settled_at timestamptz;

-- Historical decisions carry a bounded freshness deadline. Use it when the
-- original admission time is unavailable. Subtract the maximum freshness
-- window to avoid keeping historical references beyond their anniversary.
UPDATE identity_data_source_authority
SET settled_at=(body::jsonb->>'expires_at')::timestamptz - interval '120 seconds'
WHERE body::jsonb->>'decision'='remove';

CREATE INDEX identity_data_source_settled
ON identity_data_source_authority (((settled_at AT TIME ZONE 'UTC') + interval '1 year'),operation_id,source,object_id)
WHERE settled_at IS NOT NULL;
