CREATE TABLE identity_data_export_parts (
 operation_id text NOT NULL REFERENCES identity_data_requests(id), domain text NOT NULL,
 content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 26214400),
 sha256 text NOT NULL, command_revision integer NOT NULL CHECK(command_revision>0),
 PRIMARY KEY(operation_id,domain)
);
CREATE TABLE identity_data_exports (
 operation_id text PRIMARY KEY REFERENCES identity_data_requests(id),
 content bytea CHECK(octet_length(content)<=26214400),
 removed_at timestamptz
);
