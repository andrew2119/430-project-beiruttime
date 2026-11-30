CREATE TABLE l24_refund_delivery (
 operation_id uuid PRIMARY KEY REFERENCES l24_refund_bindings(operation_id),
 attempts integer NOT NULL CHECK (attempts BETWEEN 1 AND 3),
 next_attempt_at timestamptz,
 review_event_id uuid UNIQUE REFERENCES l13_money_reconciliations(event_id),
 CHECK ((attempts = 3) = (review_event_id IS NOT NULL)),
 CHECK ((next_attempt_at IS NULL) = (review_event_id IS NOT NULL))
);
