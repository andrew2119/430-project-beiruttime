-- A buyer's request to link a watch they own to a customization request, retained until Catalog answers.
-- New table only: no existing table, row or constraint is read or changed.
CREATE TABLE IF NOT EXISTS l15_watch_links (
 operation_id uuid PRIMARY KEY,
 buyer_id uuid NOT NULL,
 idempotency_key text NOT NULL CHECK(char_length(idempotency_key) BETWEEN 1 AND 100),
 digest text NOT NULL CHECK(char_length(digest)=64),
 request_id uuid NOT NULL,
 brand_id uuid NOT NULL,
 order_id uuid NOT NULL,
 watch_id uuid NOT NULL,
 request_revision integer NOT NULL CHECK(request_revision>=1),
 expected_binding_revision integer NOT NULL CHECK(expected_binding_revision>=0),
 source_revision integer NOT NULL CHECK(source_revision>=1),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','linked','refused')),
 reason text CHECK(reason IS NULL OR char_length(reason) BETWEEN 1 AND 100),
 result jsonb CHECK(result IS NULL OR jsonb_typeof(result)='object'),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 lease uuid,
 lease_until timestamptz,
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),
 settled_at timestamptz,
 UNIQUE(buyer_id,idempotency_key),
 UNIQUE(request_id,source_revision)
);
CREATE INDEX IF NOT EXISTS l15_watch_links_due ON l15_watch_links(next_attempt_at,operation_id) WHERE state='pending';
CREATE INDEX IF NOT EXISTS l15_watch_links_request ON l15_watch_links(request_id,source_revision DESC);
