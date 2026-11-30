CREATE TABLE l24_assessment_intake_scopes (
    order_id uuid PRIMARY KEY REFERENCES l24_maintenance_assessments(order_id),
    receipt_id uuid NOT NULL REFERENCES l24_maintenance_assessment_receipts(receipt_id),
    actor_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    watch_id uuid NOT NULL REFERENCES l08_watches(id),
    assignment_revision bigint NOT NULL CHECK(assignment_revision>0),
    source_held_until timestamptz NOT NULL
);
CREATE TRIGGER l24_assessment_intake_scope_fence
 BEFORE INSERT OR UPDATE OR DELETE ON l24_assessment_intake_scopes
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();

CREATE TABLE l24_assessment_opening_bindings (
    operation_id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l24_maintenance_assessments(order_id),
    binding jsonb NOT NULL CHECK(jsonb_typeof(binding)='object')
);
CREATE TRIGGER l24_assessment_opening_binding_immutable
 BEFORE UPDATE OR DELETE ON l24_assessment_opening_bindings
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();

CREATE TABLE l24_assessment_opening_cutoffs (
    watch_id uuid NOT NULL,
    binding_hash text NOT NULL,
    operation_id uuid NOT NULL REFERENCES l24_assessment_opening_bindings(operation_id),
    held_until timestamptz NOT NULL,
    PRIMARY KEY(watch_id,binding_hash),
    FOREIGN KEY(watch_id,binding_hash) REFERENCES l24_eligibility_watch_fences(watch_id,binding_hash) ON DELETE CASCADE
);
CREATE FUNCTION l24_assert_opening_cutoff() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF clock_timestamp()>=NEW.held_until THEN
        RAISE EXCEPTION 'Assessment opening custody fence expired' USING ERRCODE='55P03';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER l24_assessment_opening_commit_cutoff AFTER INSERT ON l24_assessment_opening_cutoffs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION l24_assert_opening_cutoff();
