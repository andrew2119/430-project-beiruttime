-- Add-only and safe to run twice: new tables only; no existing table, column or row is touched.
-- Way back: set BT_ELIGIBILITY_GRANTS=0. These tables then stay in place unused; never drop them on live.
CREATE TABLE IF NOT EXISTS eligibility_grants (
 id uuid PRIMARY KEY, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 request_id uuid NOT NULL, request_revision integer NOT NULL CHECK(request_revision>0),
 brand_id uuid NOT NULL, buyer_id uuid NOT NULL, watch_id uuid NOT NULL,
 purpose text NOT NULL CHECK(purpose='brand_approval'),
 quote_id uuid NOT NULL, quote_revision integer NOT NULL CHECK(quote_revision>0),
 amount_minor bigint NOT NULL CHECK(amount_minor>0), currency text NOT NULL CHECK(currency='USD'),
 consent_id uuid NOT NULL, consent_revision integer NOT NULL CHECK(consent_revision>0),
 reviewer_id uuid NOT NULL, assessor_id uuid NOT NULL, approver_id uuid NOT NULL,
 CHECK(reviewer_id<>buyer_id AND reviewer_id<>assessor_id AND reviewer_id<>approver_id),
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz, consumed_by text, consumed_at timestamptz
);
CREATE INDEX IF NOT EXISTS eligibility_grants_request ON eligibility_grants(request_id, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS eligibility_grants_quote ON eligibility_grants(quote_id, created_at DESC);
CREATE TABLE IF NOT EXISTS eligibility_grant_receipts (
 operation_id text PRIMARY KEY CHECK(length(operation_id) BETWEEN 8 AND 100),
 grant_id uuid NOT NULL REFERENCES eligibility_grants(id), bindings jsonb NOT NULL,
 status text NOT NULL CHECK(status IN ('prepared','succeeded')),
 prepared_at timestamptz NOT NULL DEFAULT now(), consumed_at timestamptz
);
