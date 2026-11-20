CREATE TABLE l13_dispute_hold_receipts (
    operation_id text PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    binding_hash text NOT NULL CHECK (binding_hash ~ '^[a-f0-9]{64}$'),
    resolves_operation_id text,
    UNIQUE (order_id, operation_id),
    UNIQUE (resolves_operation_id),
    FOREIGN KEY (order_id, resolves_operation_id)
        REFERENCES l13_dispute_hold_receipts(order_id, operation_id)
);
CREATE UNIQUE INDEX l13_one_dispute_hold_per_order
    ON l13_dispute_hold_receipts(order_id) WHERE resolves_operation_id IS NULL;
CREATE TRIGGER l13_dispute_hold_receipt_immutable
    BEFORE UPDATE OR DELETE ON l13_dispute_hold_receipts
    FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
