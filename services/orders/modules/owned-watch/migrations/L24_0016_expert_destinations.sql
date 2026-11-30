CREATE TABLE l24_expert_intake_destinations (
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    watch_id uuid NOT NULL REFERENCES l08_watches(id),
    expert_id uuid NOT NULL,
    assignment_revision bigint NOT NULL CHECK(assignment_revision>0),
    operation_id uuid NOT NULL UNIQUE,
    address text NOT NULL CHECK(length(address) BETWEEN 3 AND 1000),
    PRIMARY KEY(order_id,assignment_revision)
);
CREATE TRIGGER l24_expert_intake_destination_immutable BEFORE UPDATE OR DELETE ON l24_expert_intake_destinations
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();
