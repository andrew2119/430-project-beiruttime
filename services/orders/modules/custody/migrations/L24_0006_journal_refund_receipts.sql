CREATE TABLE l24_journal_refund_receipts (
    operation_id uuid PRIMARY KEY REFERENCES l13_money_operations(id),
    custody_operation_id text REFERENCES l24_custody_operations(operation_id),
    custody_revision integer CHECK (custody_revision > 0),
    CHECK ((custody_operation_id IS NULL) = (custody_revision IS NULL))
);
CREATE TRIGGER l24_journal_refund_receipts_immutable
    BEFORE UPDATE OR DELETE ON l24_journal_refund_receipts
    FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
