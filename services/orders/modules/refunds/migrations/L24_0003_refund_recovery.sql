ALTER TABLE l24_refund_delivery DROP CONSTRAINT l24_refund_delivery_check1;
UPDATE l24_refund_delivery SET next_attempt_at=clock_timestamp() WHERE next_attempt_at IS NULL;
ALTER TABLE l24_refund_delivery ALTER COLUMN next_attempt_at SET NOT NULL;

-- Terminal settlement closes the linked delivery review in the journal transaction.
-- Retain the original review and any independent review of the same operation.
CREATE OR REPLACE VIEW l13_money_reconciliations_active AS
 SELECT r.* FROM l13_money_reconciliations r
 WHERE NOT EXISTS (SELECT 1 FROM l13_release_recovery_resolutions x WHERE x.review_event_id=r.event_id)
 AND NOT EXISTS (
   SELECT 1 FROM l24_refund_delivery d
   JOIN l13_money_operations m ON m.id=d.operation_id
   WHERE d.review_event_id=r.event_id
     AND m.id=r.operation_id AND m.order_id=r.order_id
     AND m.kind='refund' AND m.state IN ('confirmed','declined')
 );
