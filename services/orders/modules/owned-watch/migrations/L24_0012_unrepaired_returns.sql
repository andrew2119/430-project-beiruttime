ALTER TABLE l08_watches DROP CONSTRAINT l08_watches_status_check;
ALTER TABLE l08_watches ADD CHECK (status IN ('available','reserved','fenced','editing','withdrawn','buyer_owned'));
ALTER TABLE l08_orders ADD COLUMN buyer_returned_at timestamptz;
DROP INDEX l08_one_commitment;
CREATE UNIQUE INDEX l08_one_commitment ON l08_orders(watch_id)
 WHERE state<>'expired_released' AND commitment_successor_id IS NULL AND buyer_returned_at IS NULL;

ALTER TABLE l24_assessment_handoffs ADD COLUMN attestation jsonb CHECK (jsonb_typeof(attestation)='object');

CREATE TABLE l24_unrepaired_returns (
    assessment_order_id uuid PRIMARY KEY REFERENCES l24_maintenance_assessments(order_id),
    repair_order_id uuid UNIQUE REFERENCES l08_orders(id),
    instruction_id uuid NOT NULL UNIQUE,
    instruction_revision bigint NOT NULL CHECK (instruction_revision>=1),
    source text NOT NULL CHECK (source IN ('repair_quote','repair_order_expiry')),
    scope jsonb NOT NULL CHECK (jsonb_typeof(scope)='object')
);
CREATE TABLE l24_assessment_fee_closures (
    assessment_order_id uuid PRIMARY KEY REFERENCES l24_assessment_handoffs(order_id),
    fee_minor bigint NOT NULL CHECK (fee_minor>=0),
    recovery_operator_id uuid NOT NULL,
    next_review_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '24 hours',
    release_operation_id uuid UNIQUE,
    release_binding jsonb,
    CHECK ((release_operation_id IS NULL)=(release_binding IS NULL))
);
CREATE TABLE l24_buyer_title_returns (
    watch_id uuid PRIMARY KEY REFERENCES l08_watches(id),
    assessment_order_id uuid NOT NULL UNIQUE REFERENCES l24_assessment_handoffs(order_id),
    buyer_id uuid NOT NULL,
    watch_revision bigint NOT NULL CHECK (watch_revision>=1)
);
CREATE TABLE l24_saved_assessment_payment_routes (
    buyer_id uuid PRIMARY KEY,
    route text NOT NULL CHECK (route IN ('card','whish','omt')),
    source_order_id uuid NOT NULL REFERENCES l24_maintenance_assessments(order_id)
);
CREATE TRIGGER l24_unrepaired_return_immutable BEFORE UPDATE OR DELETE ON l24_unrepaired_returns
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();

CREATE FUNCTION l24_guard_fenced_assessment_return() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE watched uuid;
BEGIN
    SELECT w.id INTO watched FROM l08_watches w JOIN l08_orders o ON o.watch_id=w.id
      WHERE o.id=NEW.assessment_order_id FOR SHARE OF w;
    IF EXISTS(SELECT 1 FROM l24_eligibility_watch_fences WHERE watch_id=watched AND held_until>clock_timestamp()) THEN
        RAISE EXCEPTION 'Current assessment custody fence' USING ERRCODE='55P03';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER l24_unrepaired_return_fence BEFORE INSERT ON l24_unrepaired_returns
 FOR EACH ROW EXECUTE FUNCTION l24_guard_fenced_assessment_return();
