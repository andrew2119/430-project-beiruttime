-- New tables only: one notice per business, shared by the staff who may act for that business.
CREATE TABLE IF NOT EXISTS l07_business_notices (
 id uuid PRIMARY KEY, organization_id uuid NOT NULL, source text NOT NULL, occurrence_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('business_chosen')), request_hash text NOT NULL CHECK(length(request_hash)=64),
 resource_id uuid NOT NULL, resource_revision integer NOT NULL CHECK(resource_revision > 0),
 event_time timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
 read_at timestamptz, cleared_at timestamptz, revision integer NOT NULL DEFAULT 1 CHECK(revision > 0),
 UNIQUE(source,occurrence_id)
);
CREATE INDEX IF NOT EXISTS l07_business_notice_owner ON l07_business_notices(organization_id,event_time DESC,id DESC) WHERE cleared_at IS NULL;
CREATE TABLE IF NOT EXISTS l07_business_notice_operations (
 organization_id uuid NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL CHECK(length(request_hash)=64),
 result jsonb NOT NULL, PRIMARY KEY(organization_id,idempotency_key)
);
