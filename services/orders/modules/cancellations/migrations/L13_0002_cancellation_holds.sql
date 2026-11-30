-- Additive: one current cancellation per order, and one more honest release origin.
CREATE TABLE l13_cancellations (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
    state text NOT NULL CHECK (state IN ('pending','accepted','declined')),
    held_at timestamptz,
    CHECK (state <> 'pending' OR held_at IS NOT NULL)
);
ALTER TABLE l13_unpaid_release_receipts DROP CONSTRAINT l13_unpaid_release_receipts_origin_check;
ALTER TABLE l13_unpaid_release_receipts ADD CONSTRAINT l13_unpaid_release_receipts_origin_check
    CHECK (origin IN ('expiry','historical','cancellation'));
