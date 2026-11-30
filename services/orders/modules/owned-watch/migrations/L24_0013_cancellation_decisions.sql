CREATE TABLE l24_d24_requests (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
    operation_id uuid NOT NULL UNIQUE,
    command jsonb NOT NULL,
    opened_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE l24_d24_decisions (
    decision_id uuid PRIMARY KEY REFERENCES l24_d24_requests(operation_id),
    order_id uuid NOT NULL UNIQUE REFERENCES l24_d24_requests(order_id),
    order_revision bigint NOT NULL CHECK (order_revision>0),
    decision jsonb NOT NULL CHECK (decision->>'rule'='D24'),
    movement_id uuid UNIQUE
);
CREATE TABLE l24_d24_return_instructions (
    order_id uuid PRIMARY KEY REFERENCES l24_d24_requests(order_id),
    instruction_id uuid NOT NULL UNIQUE,
    order_revision bigint NOT NULL CHECK(order_revision>0),
    recipient_id uuid NOT NULL,
    instruction_revision bigint NOT NULL DEFAULT 1 CHECK(instruction_revision=1)
);
CREATE TRIGGER l24_d24_return_instruction_immutable BEFORE UPDATE OR DELETE ON l24_d24_return_instructions
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();
CREATE TRIGGER l24_d24_request_fence BEFORE INSERT ON l24_d24_requests
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();

CREATE FUNCTION l24_d24_block_new_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM l08_orders WHERE id=NEW.order_id FOR UPDATE;
    IF EXISTS(SELECT 1 FROM l24_d24_requests WHERE order_id=NEW.order_id) THEN
        RAISE EXCEPTION 'Job paused by cancellation' USING ERRCODE='55P03';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER l24_d24_new_job_fence BEFORE INSERT ON l21_brand_jobs
 FOR EACH ROW EXECUTE FUNCTION l24_d24_block_new_job();

CREATE TRIGGER l24_d24_request_immutable BEFORE UPDATE OR DELETE ON l24_d24_requests
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();
CREATE TRIGGER l24_d24_decision_immutable BEFORE UPDATE OR DELETE ON l24_d24_decisions
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();
ALTER TABLE l13_unpaid_release_receipts DROP CONSTRAINT l13_unpaid_release_receipts_origin_check;
ALTER TABLE l13_unpaid_release_receipts ADD CHECK (origin IN ('expiry','historical','assessment_handback','cancellation'));
