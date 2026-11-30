CREATE TABLE identity_data_oversight_transfers (
    command_id uuid PRIMARY KEY,
    operation_id text NOT NULL REFERENCES identity_data_requests(id),
    previous_operator_id uuid NOT NULL REFERENCES identity_accounts(id),
    operator_id uuid NOT NULL REFERENCES identity_accounts(id),
    revision bigint NOT NULL CHECK (revision > 1),
    reason text NOT NULL CHECK (length(reason) BETWEEN 10 AND 500),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (operation_id, revision),
    CHECK (previous_operator_id <> operator_id)
);
