-- Authorized work on accepted Orders jobs: retained operations, durable pre-write rejections and each job's local revision.
-- New tables only: no existing table, row or constraint is read or changed.
CREATE TABLE IF NOT EXISTS l19_authorized_work_operations (
 operation_id uuid PRIMARY KEY,
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 subject_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 watch_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('progress','material_change','loss','damage','waiting_parts','waiting_customer','declined_return')),
 line_ids uuid[] NOT NULL CHECK(cardinality(line_ids) <= 100),
 source_revision integer NOT NULL CHECK(source_revision >= 1),
 quote_id uuid NOT NULL,
 quote_revision integer NOT NULL CHECK(quote_revision >= 1),
 policy_revision integer NOT NULL CHECK(policy_revision >= 1),
 body text NOT NULL CHECK(char_length(body) BETWEEN 2 AND 131072),
 result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS l19_authorized_work_operations_scope ON l19_authorized_work_operations(subject_id,organization_id,watch_id,seq);
CREATE TABLE IF NOT EXISTS l19_authorized_work_rejections (
 operation_id uuid PRIMARY KEY,
 body text NOT NULL CHECK(char_length(body) BETWEEN 2 AND 131072),
 reason text NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 64),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS l19_authorized_work_jobs (
 subject_id uuid PRIMARY KEY,
 organization_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision >= 1),
 paused boolean NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
