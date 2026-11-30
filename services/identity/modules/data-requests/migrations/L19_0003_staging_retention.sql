ALTER TABLE identity_data_export_parts
 ADD COLUMN expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours');
CREATE INDEX identity_data_export_parts_expiry ON identity_data_export_parts(expires_at,operation_id);
CREATE TABLE identity_data_part_removals (
 operation_id text NOT NULL REFERENCES identity_data_requests(id), domain text NOT NULL,
 sha256 text NOT NULL, command_revision integer NOT NULL,
 removed_at timestamptz NOT NULL, PRIMARY KEY(operation_id,domain)
);
