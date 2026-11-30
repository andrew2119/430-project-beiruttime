CREATE TABLE l24_refund_bindings (
 operation_id uuid PRIMARY KEY REFERENCES l13_money_operations(id),
 command jsonb NOT NULL,
 custody_operation_id text REFERENCES l24_custody_operations(operation_id),
 custody_revision integer,
 CHECK ((custody_operation_id IS NULL) = (custody_revision IS NULL))
);
CREATE TRIGGER l24_refund_binding_immutable BEFORE UPDATE OR DELETE ON l24_refund_bindings
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE INDEX l24_refund_dispatch_pending ON l13_money_operations(next_review_at,id)
 WHERE kind='refund' AND state='pending' AND sequence=0;
