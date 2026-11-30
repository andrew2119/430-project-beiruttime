CREATE TABLE l24_sale_refund_bases (
    movement_id uuid PRIMARY KEY REFERENCES l13_money_operations(id) DEFERRABLE INITIALLY DEFERRED,
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    decision_id uuid NOT NULL UNIQUE,
    disposition jsonb NOT NULL CHECK (jsonb_typeof(disposition)='object'),
    intent jsonb NOT NULL CHECK (jsonb_typeof(intent)='object')
);
CREATE TRIGGER l24_sale_refund_basis_immutable BEFORE UPDATE OR DELETE ON l24_sale_refund_bases
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
