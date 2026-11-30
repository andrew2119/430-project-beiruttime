ALTER TABLE identity_data_requests ADD COLUMN source_recheck_at timestamptz;
CREATE INDEX identity_data_requests_recheck ON identity_data_requests(source_recheck_at,id)
 WHERE source_recheck_at IS NOT NULL;
UPDATE identity_data_requests SET source_recheck_at=now()
 WHERE body::jsonb->>'kind'='delete' AND body::jsonb#>>'{domains,identity,state}'='failed';
