-- Independent private-watch inspection: current result, history, acknowledgements, evidence and outbox.
-- Additive and rerun-safe; undo is in the module README.
CREATE TABLE IF NOT EXISTS l18_inspection_results(
  subject_id uuid PRIMARY KEY,
  watch_id uuid NOT NULL,
  watch_revision integer NOT NULL CHECK (watch_revision >= 1),
  state text NOT NULL CHECK (state IN ('passed','failed','inconclusive')),
  revision integer NOT NULL CHECK (revision >= 1),
  body jsonb NOT NULL,
  recorded_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS l18_inspection_results_watch ON l18_inspection_results(watch_id, recorded_at DESC);
CREATE TABLE IF NOT EXISTS l18_inspection_history(
  subject_id uuid NOT NULL,
  revision integer NOT NULL,
  body jsonb NOT NULL,
  PRIMARY KEY(subject_id, revision));
CREATE TABLE IF NOT EXISTS l18_inspection_operations(
  operation_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  digest text NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS l18_inspection_evidence(
  reference uuid PRIMARY KEY,
  subject_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  size integer NOT NULL CHECK (size BETWEEN 1 AND 5000000),
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg','image/png','application/pdf')),
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_id, idempotency_key));
CREATE INDEX IF NOT EXISTS l18_inspection_evidence_subject ON l18_inspection_evidence(subject_id, created_at);
CREATE TABLE IF NOT EXISTS l18_inspection_outbox(
  event_id uuid PRIMARY KEY,
  kind text NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz);
