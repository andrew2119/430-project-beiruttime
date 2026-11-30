CREATE TABLE l24_auction_support_allocations (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
    financial_revision bigint NOT NULL CHECK (financial_revision>0)
);
CREATE TRIGGER l24_auction_support_allocation_immutable BEFORE UPDATE OR DELETE ON l24_auction_support_allocations
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();

CREATE TABLE l24_auction_payment_support (
    event_id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    financial_revision bigint NOT NULL CHECK (financial_revision >= 1),
    payment_unknown boolean NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    scope jsonb NOT NULL CHECK (jsonb_typeof(scope)='object'),
    delivery jsonb,
    delivered_at timestamptz,
    retry_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (order_id,financial_revision)
);
CREATE INDEX l24_auction_payment_support_due ON l24_auction_payment_support(retry_at,order_id,financial_revision)
 WHERE delivered_at IS NULL;
