-- A buyer's request to change something on a paid order, and the business answer.
-- Additive and safe to run again. An answer records agreement only: it moves no money and no order state.
CREATE TABLE IF NOT EXISTS l13_order_changes (
 id uuid PRIMARY KEY,
 order_id uuid NOT NULL REFERENCES l08_orders(id) ON DELETE CASCADE,
 buyer_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 request text NOT NULL CHECK(char_length(request) BETWEEN 1 AND 500),
 state text NOT NULL DEFAULT 'asked' CHECK(state IN ('asked','accepted','declined')),
 reply text NOT NULL DEFAULT '' CHECK(char_length(reply)<=500),
 asked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 answered_by uuid,
 answered_at timestamptz,
 CHECK((state='asked')=(answered_at IS NULL)),
 CHECK((answered_by IS NULL)=(answered_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS l13_one_waiting_change ON l13_order_changes(order_id) WHERE state='asked';
CREATE INDEX IF NOT EXISTS l13_order_changes_order ON l13_order_changes(order_id,asked_at DESC);
CREATE INDEX IF NOT EXISTS l13_order_changes_business ON l13_order_changes(organization_id,asked_at DESC);
CREATE INDEX IF NOT EXISTS l13_order_changes_buyer ON l13_order_changes(buyer_id,asked_at DESC);
