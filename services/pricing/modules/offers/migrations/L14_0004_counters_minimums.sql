-- A sent offer's terms never change, so a seller's counter price is its own record with its own 48 hours.
CREATE TABLE IF NOT EXISTS l14_offer_counters (
 offer_id uuid PRIMARY KEY REFERENCES l14_offers(id),
 amount_minor bigint NOT NULL CHECK(amount_minor>0),
 countered_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '48 hours',
 accepted_offer_id uuid UNIQUE REFERENCES l14_offers(id)
);
-- Seller-private. No buyer read, no event and no operation receipt carries the amount.
CREATE TABLE IF NOT EXISTS l14_offer_minimums (
 seller_scope text NOT NULL, listing_id uuid NOT NULL,
 minimum_minor bigint NOT NULL CHECK(minimum_minor>0),
 updated_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(seller_scope,listing_id)
);
