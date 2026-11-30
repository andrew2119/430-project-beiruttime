CREATE TABLE l24_assessment_write_bindings (
    purpose text NOT NULL CHECK(purpose IN ('precharge','diagnosis')),
    operation_id uuid NOT NULL,
    order_id uuid NOT NULL REFERENCES l24_maintenance_assessments(order_id),
    binding jsonb NOT NULL CHECK(jsonb_typeof(binding)='object'),
    PRIMARY KEY(purpose,operation_id)
);
CREATE TRIGGER l24_assessment_write_binding_immutable BEFORE UPDATE OR DELETE ON l24_assessment_write_bindings
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();

CREATE TABLE l24_assessment_write_cutoffs (
    watch_id uuid NOT NULL,
    binding_hash text NOT NULL,
    held_until timestamptz NOT NULL,
    PRIMARY KEY(watch_id,binding_hash),
    FOREIGN KEY(watch_id,binding_hash) REFERENCES l24_eligibility_watch_fences(watch_id,binding_hash) ON DELETE CASCADE
);
CREATE CONSTRAINT TRIGGER l24_assessment_write_commit_cutoff AFTER INSERT ON l24_assessment_write_cutoffs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION l24_assert_opening_cutoff();

CREATE TRIGGER l24_assessment_checkout_fence BEFORE INSERT ON l24_assessment_checkout_approvals
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_assessment_receipt_fence BEFORE INSERT ON l24_maintenance_assessment_receipts
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_assessment_handback_fence BEFORE INSERT ON l24_assessment_handoffs
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_assessment_payment_attempt_fence BEFORE INSERT OR UPDATE OR DELETE ON l13_payment_attempts
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_assessment_payment_posting_fence BEFORE INSERT ON l13_journal_postings
 FOR EACH ROW WHEN (NEW.movement_id IS NULL) EXECUTE FUNCTION l24_reject_fenced_watch_change();

CREATE FUNCTION l24_guard_assessment_confirmation_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE watched uuid;
BEGIN
    SELECT o.watch_id INTO watched FROM l13_payment_origins origin
      JOIN l13_journal_postings p ON p.id=origin.posting_id
      JOIN l08_orders o ON o.id=p.order_id
      JOIN l24_maintenance_assessments a ON a.order_id=o.id
      WHERE origin.confirmation_event_id=OLD.event_id;
    IF watched IS NOT NULL THEN
        PERFORM 1 FROM l08_watches WHERE id=watched FOR SHARE;
        IF EXISTS(SELECT 1 FROM l24_assessment_write_cutoffs WHERE watch_id=watched AND held_until>clock_timestamp()) THEN
            RAISE EXCEPTION 'Current assessment write fence' USING ERRCODE='55P03';
        END IF;
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER l24_assessment_confirmation_event_fence BEFORE UPDATE OR DELETE ON l13_payment_callbacks
 FOR EACH ROW EXECUTE FUNCTION l24_guard_assessment_confirmation_event();
