CREATE TABLE l24_service_work_admissions (
    job_id uuid NOT NULL REFERENCES l21_brand_jobs(id),
    actor_id uuid NOT NULL,
    valid_until timestamptz NOT NULL,
    binding jsonb NOT NULL CHECK (jsonb_typeof(binding)='object'),
    PRIMARY KEY (job_id,actor_id)
);
CREATE TRIGGER l24_service_work_hold_fence BEFORE INSERT OR UPDATE OR DELETE ON l24_service_work_holds
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_service_work_resolution_fence BEFORE INSERT OR UPDATE OR DELETE ON l24_service_work_hold_resolutions
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_service_work_assignment_fence BEFORE INSERT OR UPDATE OR DELETE ON l13_payment_recovery_assignments
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
