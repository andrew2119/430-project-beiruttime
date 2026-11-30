CREATE TABLE authorized_work_hold_receipts (
    operation uuid PRIMARY KEY REFERENCES authorized_work_operations(operation),
    receipt jsonb NOT NULL
);
