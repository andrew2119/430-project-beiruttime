-- Restore the authorization fields omitted from the current intake snapshot.
-- Only repair the exact old snapshot of the original handoff.
UPDATE l24_custody_records AS current
SET body = intake.result
FROM l24_custody_operations AS intake
JOIN l24_custody_origins AS origin USING (operation_id)
WHERE current.order_id = intake.order_id
  AND intake.request::jsonb->>'action' = 'job_intake'
  AND intake.result::jsonb @> jsonb_build_object(
      'operation_id', intake.operation_id, 'receipt_id', intake.operation_id,
      'revision', intake.revision, 'state', 'job_received')
  AND intake.result::jsonb ?& ARRAY['job_id', 'job_assignee_id', 'job_source_revision']
  AND current.body::jsonb = intake.result::jsonb - ARRAY['job_id', 'job_assignee_id', 'job_source_revision'];
