CREATE TABLE l24_seller_base_releases (
    operation_id uuid PRIMARY KEY,
    reservation_id uuid NOT NULL UNIQUE REFERENCES l24_customization_seller_bases(operation_id),
    decision_id uuid NOT NULL UNIQUE,
    command jsonb NOT NULL,
    receipt jsonb NOT NULL
);
CREATE TRIGGER l24_seller_base_release_immutable BEFORE UPDATE OR DELETE ON l24_seller_base_releases
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
