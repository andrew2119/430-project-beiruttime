UPDATE authorized_work_operations AS work
SET result = work.result || '{"state":"pending","pending_reason":"hold_conflict"}'::jsonb
FROM authorized_work_hold_conflicts AS conflict
WHERE work.operation = conflict.operation
  AND work.result->>'state' = 'paused';
