CREATE TABLE l13_movement_origins (
    operation_id uuid PRIMARY KEY REFERENCES l13_money_operations(id),
    operation_revision bigint NOT NULL CHECK (operation_revision > 0),
    confirmation_event_id uuid NOT NULL UNIQUE
        REFERENCES l13_money_callbacks(event_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TRIGGER l13_movement_origin_immutable BEFORE UPDATE OR DELETE ON l13_movement_origins
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();

CREATE TABLE l13_payment_origins (
    posting_id uuid PRIMARY KEY REFERENCES l13_journal_postings(id),
    confirmation_event_id uuid NOT NULL UNIQUE REFERENCES l13_payment_callbacks(event_id)
);
CREATE TRIGGER l13_payment_origin_immutable BEFORE UPDATE OR DELETE ON l13_payment_origins
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
