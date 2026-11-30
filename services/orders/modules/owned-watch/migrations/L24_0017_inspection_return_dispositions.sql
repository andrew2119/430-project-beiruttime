CREATE TABLE l24_inspection_return_dispositions (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
    operation_id uuid NOT NULL UNIQUE,
    collection_operation_id uuid NOT NULL UNIQUE REFERENCES l13_money_operations(id),
    command jsonb NOT NULL,
    receipt jsonb NOT NULL
);
CREATE TRIGGER l24_inspection_return_disposition_immutable BEFORE UPDATE OR DELETE ON l24_inspection_return_dispositions
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();
