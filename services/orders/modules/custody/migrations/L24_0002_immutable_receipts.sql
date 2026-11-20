CREATE UNIQUE INDEX l24_custody_order_revision ON l24_custody_operations(order_id,revision);
CREATE TRIGGER l24_custody_receipt_immutable BEFORE UPDATE OR DELETE ON l24_custody_operations
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
