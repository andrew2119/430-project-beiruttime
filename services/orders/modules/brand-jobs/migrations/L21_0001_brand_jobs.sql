CREATE TABLE l21_brand_jobs (
 id uuid PRIMARY KEY,
 order_id uuid NOT NULL UNIQUE REFERENCES l08_orders(id),
 watch_id uuid NOT NULL,
 quote_id uuid NOT NULL,
 quote_revision bigint NOT NULL,
 assignee_id text NOT NULL,
 source_revision bigint NOT NULL,
 binding jsonb NOT NULL,
 UNIQUE(watch_id,quote_id,quote_revision)
);
CREATE TABLE l21_brand_job_operations (
 operation_id text PRIMARY KEY,
 command jsonb NOT NULL,
 job_id uuid NOT NULL REFERENCES l21_brand_jobs(id),
 receipt jsonb NOT NULL
);
CREATE TRIGGER l21_brand_job_immutable BEFORE UPDATE OR DELETE ON l21_brand_jobs
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l21_brand_job_operation_immutable BEFORE UPDATE OR DELETE ON l21_brand_job_operations
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TABLE l21_brand_job_recovery (
 operation_id text PRIMARY KEY,
 command jsonb NOT NULL,
 order_id uuid NOT NULL REFERENCES l08_orders(id),
 operator_id uuid NOT NULL,
 opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 next_action text NOT NULL DEFAULT 'reconcile_original_job',
 next_review_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '24 hours',
 escalate_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '48 hours'
);
CREATE TRIGGER l21_brand_job_recovery_immutable BEFORE UPDATE OR DELETE ON l21_brand_job_recovery
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
