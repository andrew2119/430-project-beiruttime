CREATE TABLE identity_data_restore_assignments (
    command_id uuid PRIMARY KEY,
    operation_id text NOT NULL REFERENCES identity_data_requests(id),
    subject_id uuid NOT NULL REFERENCES identity_accounts(id),
    organization_id uuid,
    reader_id uuid NOT NULL REFERENCES identity_accounts(id),
    administrator_id uuid NOT NULL REFERENCES identity_accounts(id),
    grant_id uuid REFERENCES identity_access_grants(id),
    revision bigint NOT NULL CHECK (revision > 0),
    reason text NOT NULL CHECK (length(reason) BETWEEN 10 AND 500),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (operation_id, reader_id, revision),
    CHECK (administrator_id <> reader_id AND administrator_id <> subject_id AND reader_id <> subject_id)
);
