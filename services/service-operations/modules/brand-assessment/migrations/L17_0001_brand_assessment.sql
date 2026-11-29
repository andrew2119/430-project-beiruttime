-- Brand assessment records, retained operation receipts, append-only history and the Catalog correction outbox.
-- New tables only: no existing table, row or constraint is read or changed.
CREATE TABLE IF NOT EXISTS l17_assessment_records (
 subject_id text PRIMARY KEY CHECK(char_length(subject_id) BETWEEN 1 AND 100),
 organization_id text NOT NULL CHECK(char_length(organization_id) BETWEEN 1 AND 100),
 body jsonb NOT NULL CHECK(jsonb_typeof(body)='object'),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS l17_assessment_records_organization ON l17_assessment_records(organization_id,subject_id);
CREATE TABLE IF NOT EXISTS l17_assessment_receipts (
 operation_id text PRIMARY KEY CHECK(char_length(operation_id) BETWEEN 8 AND 100),
 subject_id text NOT NULL CHECK(char_length(subject_id) BETWEEN 1 AND 100),
 digest text NOT NULL CHECK(char_length(digest)=64),
 body jsonb NOT NULL CHECK(jsonb_typeof(body)='object'),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS l17_assessment_history (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 subject_id text NOT NULL CHECK(char_length(subject_id) BETWEEN 1 AND 100),
 body jsonb NOT NULL CHECK(jsonb_typeof(body)='object'),
 recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS l17_assessment_history_subject ON l17_assessment_history(subject_id,id);
CREATE TABLE IF NOT EXISTS l17_assessment_outbox (
 operation_id text PRIMARY KEY REFERENCES l17_assessment_receipts(operation_id),
 subject_id text NOT NULL CHECK(char_length(subject_id) BETWEEN 1 AND 100),
 body jsonb NOT NULL CHECK(jsonb_typeof(body)='object'),
 delivered boolean NOT NULL DEFAULT false,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 next_at timestamptz NOT NULL DEFAULT '-infinity',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS l17_assessment_outbox_due ON l17_assessment_outbox(next_at,created_at) WHERE NOT delivered AND attempts<5;
