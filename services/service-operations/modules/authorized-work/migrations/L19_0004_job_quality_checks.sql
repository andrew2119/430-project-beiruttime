-- A second staff member's quality check of finished work. A failed check reopens the job.
-- New table only: no existing table, row or constraint is read or changed.
CREATE TABLE IF NOT EXISTS l19_authorized_work_checks (
 operation_id uuid PRIMARY KEY,
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 subject_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 watch_id uuid NOT NULL,
 after_seq bigint NOT NULL CHECK(after_seq >= 1),
 source_revision integer NOT NULL CHECK(source_revision >= 1),
 quote_id uuid NOT NULL,
 quote_revision integer NOT NULL CHECK(quote_revision >= 1),
 policy_revision integer NOT NULL CHECK(policy_revision >= 1),
 passed boolean NOT NULL,
 body text NOT NULL CHECK(char_length(body) BETWEEN 2 AND 131072),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS l19_authorized_work_checks_scope ON l19_authorized_work_checks(subject_id,organization_id,watch_id,seq);
