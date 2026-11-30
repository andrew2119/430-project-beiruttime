UPDATE authorized_work_jobs AS job
SET paused = true
FROM authorized_work_operations AS operation
WHERE operation.subject = job.subject
  AND operation.organization = job.organization
  AND operation.result->'revision' = to_jsonb(job.revision)
  AND operation.body->>'kind' IN ('waiting_parts', 'waiting_customer');
