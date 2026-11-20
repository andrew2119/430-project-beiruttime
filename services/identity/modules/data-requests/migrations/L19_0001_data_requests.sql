CREATE TABLE identity_data_requests (id text PRIMARY KEY, scope text NOT NULL, body text NOT NULL);
CREATE INDEX identity_data_requests_scope ON identity_data_requests(scope,id);
CREATE TABLE identity_data_outbox (id text PRIMARY KEY, operation text NOT NULL REFERENCES identity_data_requests(id), domain text NOT NULL, command_revision integer NOT NULL DEFAULT 1, attempts integer NOT NULL DEFAULT 0);
CREATE TABLE identity_data_inbox (id text PRIMARY KEY, operation text NOT NULL REFERENCES identity_data_requests(id), body text NOT NULL);
CREATE TABLE identity_data_retention (id text PRIMARY KEY, scope text NOT NULL, body text NOT NULL);
CREATE TABLE identity_data_tombstones (
 source text NOT NULL, object_id uuid NOT NULL, subject_id uuid NOT NULL,
 operation_id text, removed_at timestamptz NOT NULL, source_revision bigint NOT NULL CHECK(source_revision>0),
 PRIMARY KEY(source,object_id)
);
