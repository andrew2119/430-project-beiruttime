INSERT INTO l13_job_grant_redemptions(grant_id, order_id, purpose, operation_key)
SELECT DISTINCT ON (binding->>'execution_grant_id')
    (binding->>'execution_grant_id')::uuid, order_id, 'execution', binding->>'operation_id'
FROM l21_brand_jobs
WHERE binding->>'execution_grant_id' IS NOT NULL
ORDER BY binding->>'execution_grant_id', order_id
ON CONFLICT DO NOTHING;
