ALTER TABLE l08_orders ADD COLUMN delivery_terms_required boolean NOT NULL DEFAULT false;
ALTER TABLE l08_orders ALTER COLUMN delivery_terms_required SET DEFAULT true;

CREATE TABLE l24_sale_delivery_terms (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
    operation_id uuid NOT NULL UNIQUE,
    buyer_id uuid NOT NULL,
    source_revision bigint NOT NULL CHECK (source_revision >= 1),
    command jsonb NOT NULL,
    accepted_listing jsonb NOT NULL
);
CREATE TRIGGER l24_sale_delivery_terms_immutable BEFORE UPDATE OR DELETE ON l24_sale_delivery_terms
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l24_sale_delivery_terms_fence BEFORE INSERT ON l24_sale_delivery_terms
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
