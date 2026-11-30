ALTER TABLE l08_watches DROP CONSTRAINT l08_watches_sale_mode_check;
ALTER TABLE l08_watches ADD CONSTRAINT l08_watches_sale_mode_check
 CHECK (sale_mode IN ('fixed','auction','seller_base','owned_job'));

CREATE TABLE l24_customization_intake_receipts (
    receipt_id uuid PRIMARY KEY,
    request_id uuid NOT NULL,
    request_revision bigint NOT NULL CHECK (request_revision>0),
    watch_id uuid NOT NULL,
    buyer_id uuid NOT NULL,
    brand_id uuid NOT NULL,
    received_at timestamptz NOT NULL,
    received_by uuid NOT NULL,
    watch_revision bigint NOT NULL CHECK (watch_revision>0),
    receipt_revision bigint NOT NULL CHECK (receipt_revision>0),
    proof_id uuid NOT NULL UNIQUE,
    command_digest text NOT NULL,
    UNIQUE (request_id,request_revision),
    UNIQUE (watch_id,watch_revision)
);
CREATE TRIGGER l24_customization_intake_immutable BEFORE UPDATE OR DELETE ON l24_customization_intake_receipts
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();

CREATE TABLE l24_customization_confirmed_orders (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id) DEFERRABLE INITIALLY DEFERRED,
    receipt_id uuid NOT NULL REFERENCES l24_customization_intake_receipts(receipt_id),
    confirmation_revision bigint NOT NULL CHECK (confirmation_revision>0)
);
CREATE TRIGGER l24_customization_confirmation_immutable BEFORE UPDATE OR DELETE ON l24_customization_confirmed_orders
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
