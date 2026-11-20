CREATE TABLE identity_data_removal_cursors (
 operation_id text NOT NULL REFERENCES identity_data_requests(id),
 source text NOT NULL,
 after_id uuid NOT NULL,
 PRIMARY KEY(operation_id,source)
);
