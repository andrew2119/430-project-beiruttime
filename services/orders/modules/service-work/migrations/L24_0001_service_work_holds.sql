CREATE TABLE l24_service_work_holds (
    operation_id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    request_digest text NOT NULL,
    hold_revision bigint NOT NULL CHECK (hold_revision > 0),
    receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt)='object'),
    UNIQUE (order_id,hold_revision)
);
CREATE TRIGGER l24_service_work_holds_immutable BEFORE UPDATE OR DELETE ON l24_service_work_holds
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
