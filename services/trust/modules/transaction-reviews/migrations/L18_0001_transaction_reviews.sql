-- Saved transaction reviews: one per released purchase. Additive and safe to run again.
CREATE TABLE IF NOT EXISTS l18_transaction_reviews (
  purchase_id text PRIMARY KEY,
  review_ref text NOT NULL UNIQUE,
  seller_id text NOT NULL,
  organization_id text,
  buyer_id text NOT NULL,
  watch_id text NOT NULL,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 2000),
  visible boolean NOT NULL DEFAULT true,
  revision integer NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS l18_transaction_reviews_seller
  ON l18_transaction_reviews (seller_id, created_at DESC, purchase_id) WHERE visible;
CREATE INDEX IF NOT EXISTS l18_transaction_reviews_business
  ON l18_transaction_reviews (organization_id, created_at DESC, purchase_id) WHERE visible;
CREATE TABLE IF NOT EXISTS l18_transaction_review_receipts (
  operation_id text PRIMARY KEY,
  actor_id text NOT NULL,
  payload text NOT NULL,
  result text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Carries no text, identities or reasons.
CREATE TABLE IF NOT EXISTS l18_transaction_review_outbox (
  operation_id text PRIMARY KEY,
  payload text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
