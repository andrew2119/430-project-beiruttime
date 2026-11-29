-- Incident holds on accepted business jobs: one row per hold operation, numbered per job.
-- New table only: no existing table, row or constraint is read or changed.
-- It keeps references and a digest of the incident only, never the note itself.
CREATE TABLE IF NOT EXISTS l19_order_work_holds (
 operation_id uuid PRIMARY KEY,
 order_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('loss','damage','material_change')),
 digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
 hold_revision integer NOT NULL CHECK(hold_revision >= 1),
 receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(order_id,hold_revision)
);
