CREATE TABLE l24_maintenance_assessments (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
    operation_id uuid NOT NULL UNIQUE,
    request_id uuid NOT NULL UNIQUE,
    request_revision integer NOT NULL CHECK (request_revision >= 1),
    brand_id uuid NOT NULL,
    reservation_input_watch_revision bigint NOT NULL CHECK (reservation_input_watch_revision >= 1),
    command jsonb NOT NULL
);

CREATE TABLE l24_maintenance_assessment_receipts (
    receipt_id uuid PRIMARY KEY,
    order_id uuid NOT NULL UNIQUE REFERENCES l24_maintenance_assessments(order_id),
    received_by uuid NOT NULL,
    watch_revision bigint NOT NULL CHECK (watch_revision >= 1),
    receipt_revision bigint NOT NULL CHECK (receipt_revision >= 1),
    incident_revision bigint NOT NULL DEFAULT 0 CHECK (incident_revision >= 0),
    received_at timestamptz NOT NULL,
    command jsonb NOT NULL
);
