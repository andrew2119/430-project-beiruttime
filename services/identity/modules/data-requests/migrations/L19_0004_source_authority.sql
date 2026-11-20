CREATE TABLE identity_data_source_authority (
 operation_id text NOT NULL REFERENCES identity_data_requests(id),
 source text NOT NULL, object_id uuid NOT NULL, body text NOT NULL,
 PRIMARY KEY(operation_id,source,object_id)
);
