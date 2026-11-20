INSERT INTO l13_legacy_release_reservations(operation_id)
 SELECT m.id FROM l13_money_operations m
 WHERE m.kind='release' AND m.state='pending'
   AND NOT EXISTS (SELECT 1 FROM l24_release_bindings b WHERE b.movement_id=m.id);

CREATE TABLE l24_legacy_release_receipts (
    operation_id uuid PRIMARY KEY REFERENCES l13_legacy_release_reservations(operation_id),
    custody_operation_id text NOT NULL REFERENCES l24_custody_origins(operation_id)
);
CREATE TRIGGER l24_legacy_release_receipt_immutable BEFORE UPDATE OR DELETE ON l24_legacy_release_receipts
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
