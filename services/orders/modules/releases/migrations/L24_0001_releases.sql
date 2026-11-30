-- One row per release command, with the answer it got. A released sale points at its journal movement.
CREATE TABLE l24_release_bindings (
 operation_id uuid PRIMARY KEY,
 order_id uuid NOT NULL REFERENCES l08_orders(id),
 command jsonb NOT NULL,
 result jsonb NOT NULL,
 movement_id uuid UNIQUE REFERENCES l13_money_operations(id)
);
CREATE TRIGGER l24_release_binding_immutable BEFORE UPDATE OR DELETE ON l24_release_bindings
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
