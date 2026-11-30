-- Saved watches: new tables only. Nothing here reads, alters or removes an existing table or row.
-- A saved row keeps the listing's public facts as last seen, so it can still be named after the listing leaves the market.
CREATE TABLE IF NOT EXISTS l22_saved_watches (
  owner_id uuid NOT NULL,
  listing_id text NOT NULL CHECK (length(listing_id) BETWEEN 1 AND 128),
  revision integer NOT NULL CHECK (revision >= 1),
  saved boolean NOT NULL,
  alerts text[] NOT NULL DEFAULT '{}' CHECK (alerts <@ ARRAY['price', 'bid', 'ending', 'sold']::text[]),
  alert_since jsonb NOT NULL DEFAULT '{}'::jsonb,
  facts jsonb NOT NULL DEFAULT '{}'::jsonb,
  seen jsonb NOT NULL DEFAULT '{}'::jsonb,
  saved_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, listing_id)
);
CREATE INDEX IF NOT EXISTS l22_saved_watches_owner ON l22_saved_watches (owner_id, saved_at DESC, listing_id) WHERE saved;
CREATE INDEX IF NOT EXISTS l22_saved_watches_due ON l22_saved_watches (checked_at) WHERE saved;

CREATE TABLE IF NOT EXISTS l22_saved_watch_operations (
  owner_id uuid NOT NULL,
  operation_id text NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 128),
  request_hash text NOT NULL CHECK (length(request_hash) = 64),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, operation_id)
);

CREATE TABLE IF NOT EXISTS l22_saved_watch_alerts (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  listing_id text NOT NULL CHECK (length(listing_id) BETWEEN 1 AND 128),
  kind text NOT NULL CHECK (kind IN ('price', 'bid', 'ending', 'sold')),
  occurrence text NOT NULL CHECK (length(occurrence) BETWEEN 1 AND 200),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  sample boolean NOT NULL,
  event_time timestamptz NOT NULL,
  read_at timestamptz,
  cleared_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  UNIQUE (owner_id, listing_id, kind, occurrence)
);
CREATE INDEX IF NOT EXISTS l22_saved_watch_alerts_owner ON l22_saved_watch_alerts (owner_id, event_time DESC, id DESC) WHERE cleared_at IS NULL;
