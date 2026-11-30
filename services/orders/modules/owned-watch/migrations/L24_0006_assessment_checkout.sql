CREATE TABLE l24_assessment_checkout_approvals (
    order_id uuid PRIMARY KEY REFERENCES l24_maintenance_assessments(order_id),
    receipt_id uuid NOT NULL REFERENCES l24_maintenance_assessment_receipts(receipt_id),
    confirmation jsonb NOT NULL CHECK (jsonb_typeof(confirmation)='object')
);

CREATE FUNCTION l24_guard_assessment_notice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM l24_maintenance_assessments WHERE order_id=NEW.order_id)
       AND NOT EXISTS (SELECT 1 FROM l24_assessment_checkout_approvals WHERE order_id=NEW.order_id) THEN
        RAISE EXCEPTION 'Assessment physical confirmation is required before notice';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER l24_guard_assessment_notice BEFORE INSERT ON l13_payment_notices
 FOR EACH ROW EXECUTE FUNCTION l24_guard_assessment_notice();

ALTER TABLE l13_unpaid_release_receipts DROP CONSTRAINT l13_unpaid_release_receipts_origin_check;
ALTER TABLE l13_unpaid_release_receipts ADD CHECK (origin IN ('expiry','historical','assessment_handback'));

CREATE TABLE l24_assessment_handoffs (
    order_id uuid PRIMARY KEY REFERENCES l24_maintenance_assessments(order_id),
    receipt_id uuid NOT NULL REFERENCES l24_maintenance_assessment_receipts(receipt_id),
    operation_id uuid NOT NULL UNIQUE,
    buyer_id uuid NOT NULL,
    approval_id uuid NOT NULL,
    approval_revision bigint NOT NULL CHECK (approval_revision >= 1),
    received_at timestamptz NOT NULL,
    command jsonb NOT NULL
);

CREATE FUNCTION l24_guard_assessment_unpaid_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.state='expired_released' AND EXISTS (
        SELECT 1 FROM l24_maintenance_assessment_receipts r WHERE r.order_id=NEW.id
        AND NOT EXISTS (SELECT 1 FROM l24_assessment_handoffs h WHERE h.order_id=NEW.id AND h.receipt_id=r.receipt_id)
    ) THEN
        RAISE EXCEPTION 'Assessment custody has no controlled handback';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER l24_guard_assessment_unpaid_release BEFORE UPDATE ON l08_orders
 FOR EACH ROW EXECUTE FUNCTION l24_guard_assessment_unpaid_release();

CREATE TRIGGER l24_assessment_reservation_immutable BEFORE UPDATE OR DELETE ON l24_maintenance_assessments
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l24_assessment_receipt_immutable BEFORE UPDATE OR DELETE ON l24_maintenance_assessment_receipts
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l24_assessment_checkout_immutable BEFORE UPDATE OR DELETE ON l24_assessment_checkout_approvals
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l24_assessment_handback_immutable BEFORE UPDATE OR DELETE ON l24_assessment_handoffs
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
