CREATE TABLE authorized_work_jobs (
 subject uuid NOT NULL, organization uuid NOT NULL, revision integer NOT NULL CHECK(revision>0),
 paused boolean NOT NULL, PRIMARY KEY(subject,organization)
);
CREATE TABLE authorized_work_operations (
 operation uuid PRIMARY KEY, subject uuid NOT NULL, actor uuid NOT NULL,
 organization uuid NOT NULL, body jsonb NOT NULL, result jsonb NOT NULL
);
CREATE INDEX authorized_work_scope ON authorized_work_operations(subject,organization);
CREATE TABLE authorized_work_outbox (
 operation uuid PRIMARY KEY REFERENCES authorized_work_operations(operation), payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), acknowledged_at timestamptz
);
CREATE TABLE authorized_work_rejections (
 operation uuid PRIMARY KEY, body jsonb NOT NULL, reason text NOT NULL
);
