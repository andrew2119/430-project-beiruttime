CREATE TABLE quality_records (
 organization uuid NOT NULL, job uuid NOT NULL, revision integer NOT NULL CHECK(revision>0),
 command jsonb NOT NULL, receipt jsonb NOT NULL, PRIMARY KEY(organization,job)
);
CREATE TABLE quality_operations (
 operation uuid PRIMARY KEY, organization uuid NOT NULL, job uuid NOT NULL,
 actor uuid NOT NULL, command jsonb NOT NULL, receipt jsonb NOT NULL
);
CREATE INDEX quality_operations_scope ON quality_operations(organization,job,actor);
CREATE TABLE quality_outbox (
 operation uuid PRIMARY KEY REFERENCES quality_operations(operation), payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), acknowledged_at timestamptz
);
CREATE TABLE quality_followups (
 operation uuid PRIMARY KEY REFERENCES quality_operations(operation), body jsonb NOT NULL,
 resolved_at timestamptz
);
