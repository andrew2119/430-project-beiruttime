-- Disputes: one case per order, operations with their Orders binding, reviewer assignment, evidence and outbox.
-- Additive and rerun-safe; undo is in the module README.
CREATE TABLE IF NOT EXISTS l18_dispute_cases(
  subject_id text PRIMARY KEY,
  watch_id text NOT NULL,
  buyer_id text NOT NULL,
  seller_id text NOT NULL,
  organization_id text,
  state text NOT NULL CHECK (state IN ('hold_pending','open','responded','refund_pending','release_pending',
                                       'refunded','released','denied')),
  revision integer NOT NULL CHECK (revision >= 1),
  body jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS l18_dispute_cases_buyer ON l18_dispute_cases(buyer_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS l18_dispute_cases_seller ON l18_dispute_cases(seller_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS l18_dispute_cases_organization ON l18_dispute_cases(organization_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS l18_dispute_cases_state ON l18_dispute_cases(state, updated_at);
CREATE TABLE IF NOT EXISTS l18_dispute_operations(
  operation_id text PRIMARY KEY,
  subject_id text NOT NULL,
  actor_id text NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  binding jsonb,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS l18_dispute_operations_pending ON l18_dispute_operations(subject_id, created_at)
  WHERE binding IS NOT NULL;
CREATE TABLE IF NOT EXISTS l18_dispute_assignments(
  subject_id text PRIMARY KEY,
  reviewer_id text NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  assigned_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS l18_dispute_evidence(
  reference uuid PRIMARY KEY,
  subject_id text NOT NULL,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  size integer NOT NULL CHECK (size BETWEEN 1 AND 5000000),
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg','image/png','application/pdf')),
  content bytea NOT NULL,
  attached boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_id, idempotency_key));
CREATE INDEX IF NOT EXISTS l18_dispute_evidence_subject ON l18_dispute_evidence(subject_id, created_at);
CREATE TABLE IF NOT EXISTS l18_dispute_outbox(
  event_id uuid PRIMARY KEY,
  kind text NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz);
