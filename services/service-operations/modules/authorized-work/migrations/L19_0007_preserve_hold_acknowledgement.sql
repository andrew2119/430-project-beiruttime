-- Repair the receipt projection while retaining the original and conflicting evidence.
UPDATE authorized_work_operations AS work
SET result = work.result || jsonb_build_object(
    'state', 'paused',
    'pending_reason', NULL::text,
    'hold_revision', receipt.receipt->'hold_revision'
)
FROM authorized_work_hold_conflicts AS conflict
JOIN authorized_work_hold_receipts AS receipt USING (operation)
JOIN authorized_work_outbox AS delivery USING (operation)
WHERE work.operation = conflict.operation
  AND work.result->>'state' = 'pending'
  AND work.result->>'pending_reason' = 'hold_conflict'
  AND delivery.acknowledged_at IS NOT NULL;
