CREATE TABLE authorized_work_hold_conflicts (
    operation uuid REFERENCES authorized_work_hold_receipts(operation) PRIMARY KEY,
    conflicting_receipt jsonb NOT NULL,
    detected_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
