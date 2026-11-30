CREATE TABLE l13_dispute_refund_decisions (
    operation_id text PRIMARY KEY,
    order_id uuid NOT NULL,
    hold_operation_id text NOT NULL,
    binding_hash text NOT NULL CHECK (binding_hash ~ '^[a-f0-9]{64}$'),
    movement_id uuid NOT NULL UNIQUE REFERENCES l13_money_operations(id),
    custody_operation_id text NOT NULL,
    custody_revision integer NOT NULL CHECK (custody_revision > 0),
    FOREIGN KEY (order_id, hold_operation_id)
        REFERENCES l13_dispute_hold_receipts(order_id, operation_id)
);
CREATE INDEX l13_dispute_refund_by_hold ON l13_dispute_refund_decisions(hold_operation_id);
CREATE TRIGGER l13_dispute_refund_decision_immutable
    BEFORE UPDATE OR DELETE ON l13_dispute_refund_decisions
    FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();

CREATE FUNCTION l13_resolve_dispute_on_refund_posting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO l13_dispute_hold_receipts(operation_id,order_id,binding_hash,resolves_operation_id)
    SELECT d.operation_id,d.order_id,d.binding_hash,d.hold_operation_id
    FROM l13_dispute_refund_decisions d
    JOIN l13_money_operations m ON m.id=d.movement_id AND m.order_id=d.order_id
    JOIN l13_movement_origins o ON o.operation_id=m.id AND o.operation_revision=m.revision
    WHERE d.movement_id=NEW.movement_id AND d.order_id=NEW.order_id
      AND m.kind='refund' AND m.state='confirmed' AND m.amount_minor=NEW.total_minor;
    RETURN NULL;
END;
$$;
CREATE TRIGGER l13_resolve_dispute_on_refund_posting
    AFTER INSERT ON l13_journal_postings FOR EACH ROW
    WHEN (NEW.movement_id IS NOT NULL) EXECUTE FUNCTION l13_resolve_dispute_on_refund_posting();
