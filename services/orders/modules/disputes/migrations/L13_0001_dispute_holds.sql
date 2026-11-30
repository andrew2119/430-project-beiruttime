-- Additive and rerun-safe: two new tables, nothing existing changes (held=live-272).
-- Undo, only before any dispute is recorded: DROP TABLE IF EXISTS l13_dispute_applications; DROP TABLE IF EXISTS l13_dispute_holds;
CREATE TABLE IF NOT EXISTS l13_dispute_holds (
 order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
 subject_id text NOT NULL CHECK(length(subject_id) BETWEEN 1 AND 128),
 hold_operation_id text NOT NULL UNIQUE CHECK(hold_operation_id ~ '^[a-zA-Z0-9_-]{8,160}$'),
 state text NOT NULL CHECK(state IN ('held','refund_reserved','refunded','released')),
 reviewer_id uuid,
 permitted_minor bigint NOT NULL DEFAULT 0 CHECK(permitted_minor>=0 AND permitted_minor<=9000000000000),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS l13_dispute_applications (
 financial_operation_id text PRIMARY KEY CHECK(financial_operation_id ~ '^[a-zA-Z0-9_-]{8,160}$'),
 order_id uuid NOT NULL REFERENCES l08_orders(id),
 action text NOT NULL CHECK(action IN ('open','refund','release')),
 binding_hash text NOT NULL CHECK(binding_hash ~ '^[a-f0-9]{64}$'),
 actor_id uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','confirmed','denied')),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 64),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS l13_dispute_applications_order ON l13_dispute_applications(order_id, created_at);
