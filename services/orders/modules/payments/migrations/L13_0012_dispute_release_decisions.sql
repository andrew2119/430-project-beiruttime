CREATE TABLE l13_dispute_release_decisions (
    order_id uuid PRIMARY KEY,
    operation_id text NOT NULL UNIQUE,
    destination_id text NOT NULL,
    receipt_source_id uuid NOT NULL,
    receipt_revision bigint NOT NULL CHECK (receipt_revision > 0),
    original_transfer_id uuid REFERENCES l13_money_operations(id),
    FOREIGN KEY (order_id, operation_id)
        REFERENCES l13_dispute_hold_receipts(order_id, operation_id)
);
CREATE TRIGGER l13_dispute_release_decision_immutable
    BEFORE UPDATE OR DELETE ON l13_dispute_release_decisions
    FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
