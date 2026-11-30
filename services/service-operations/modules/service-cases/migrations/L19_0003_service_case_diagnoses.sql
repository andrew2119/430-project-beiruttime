-- A care business's diagnosis of one customer's saved care request: the lines a price is made from.
-- Each business has its own row, so a customer who moves to another business overwrites nothing.
-- New table only: no existing table, row or constraint is read or changed.
CREATE TABLE IF NOT EXISTS service_case_diagnoses (
 case_id uuid NOT NULL,
 case_revision integer NOT NULL CHECK(case_revision >= 1),
 assessment_id uuid NOT NULL UNIQUE,
 revision integer NOT NULL CHECK(revision >= 1),
 organization_id uuid NOT NULL,
 buyer_id uuid NOT NULL,
 author_id uuid NOT NULL,
 diagnosis text NOT NULL CHECK(char_length(diagnosis) BETWEEN 1 AND 2000),
 lines jsonb NOT NULL CHECK(jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 40),
 held_operation text CHECK(char_length(held_operation) BETWEEN 8 AND 200),
 held_until timestamptz,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(case_id,organization_id),
 CHECK((held_operation IS NULL) = (held_until IS NULL))
);
CREATE INDEX IF NOT EXISTS service_case_diagnoses_business ON service_case_diagnoses(organization_id,updated_at DESC,case_id);
