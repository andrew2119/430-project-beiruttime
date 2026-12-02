-- Brand job authorizations: new tables only; no existing table, column or row is read or changed.
-- Add-only and safe to run twice. Way back: stop sending customization job authorizations (the routes are
-- unused without callers), or run downgrade/L21_0001_job_authorizations.sql in one transaction before the
-- earlier Orders code starts. On live the tables stay in place unused; never drop them there.
CREATE TABLE IF NOT EXISTS l21_job_authorizations (
 order_id uuid PRIMARY KEY,
 operation_id text NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 1 AND 100),
 job_id uuid NOT NULL,
 assignee_id uuid NOT NULL,
 source_revision integer NOT NULL CHECK(source_revision >= 0),
 binding jsonb NOT NULL CHECK(jsonb_typeof(binding)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS l21_job_recoveries (
 operation_id text PRIMARY KEY CHECK(length(operation_id) BETWEEN 1 AND 100),
 order_id uuid NOT NULL,
 binding jsonb NOT NULL CHECK(jsonb_typeof(binding)='object'),
 operator_id text NOT NULL CHECK(length(operator_id) BETWEEN 1 AND 100),
 escalation_actor_id text NOT NULL CHECK(length(escalation_actor_id) BETWEEN 1 AND 100),
 next_action text NOT NULL CHECK(length(next_action) BETWEEN 1 AND 100),
 opened_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS l21_job_recoveries_order ON l21_job_recoveries(order_id);
