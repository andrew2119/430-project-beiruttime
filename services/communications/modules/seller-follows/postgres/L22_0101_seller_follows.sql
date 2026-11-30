-- Followed sellers: new tables only. Nothing here reads, alters or removes an existing table or row.
-- A notice names one publication of a listing (listing and publication revision) for one follower;
-- only publications after the follow began are noticed.
CREATE TABLE IF NOT EXISTS l22_follows (
  actor_id uuid NOT NULL,
  seller_id uuid NOT NULL,
  following boolean NOT NULL,
  alerts boolean NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  facts jsonb NOT NULL DEFAULT '{}'::jsonb,
  since timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, seller_id),
  CHECK (following OR NOT alerts)
);
CREATE INDEX IF NOT EXISTS l22_follows_actor ON l22_follows (actor_id, updated_at DESC, seller_id);
CREATE INDEX IF NOT EXISTS l22_follows_due ON l22_follows (checked_at) WHERE following AND alerts;

CREATE TABLE IF NOT EXISTS l22_follow_operations (
  actor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (length(request_hash) = 64),
  receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, operation_id)
);

CREATE TABLE IF NOT EXISTS l22_follow_notices (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  seller_id uuid NOT NULL,
  listing_id text NOT NULL CHECK (length(listing_id) BETWEEN 1 AND 128),
  publication_revision integer NOT NULL CHECK (publication_revision >= 1),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  sample boolean NOT NULL,
  occurred_at timestamptz NOT NULL,
  read_at timestamptz,
  cleared_at timestamptz,
  notice_revision integer NOT NULL DEFAULT 1 CHECK (notice_revision >= 1),
  UNIQUE (actor_id, listing_id, publication_revision)
);
CREATE INDEX IF NOT EXISTS l22_follow_notices_actor ON l22_follow_notices (actor_id, occurred_at DESC, id DESC) WHERE cleared_at IS NULL;
