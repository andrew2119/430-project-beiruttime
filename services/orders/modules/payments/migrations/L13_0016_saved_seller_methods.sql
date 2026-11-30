CREATE TABLE l13_saved_seller_methods (
    id uuid PRIMARY KEY,
    seller_id uuid NOT NULL,
    revision bigint NOT NULL CHECK(revision>0),
    route text NOT NULL CHECK(route IN ('card','whish','omt')),
    expected_revision bigint NOT NULL CHECK(expected_revision>=0 AND expected_revision=revision-1),
    UNIQUE(seller_id,revision)
);
CREATE TRIGGER l13_saved_method_immutable BEFORE UPDATE OR DELETE ON l13_saved_seller_methods
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
