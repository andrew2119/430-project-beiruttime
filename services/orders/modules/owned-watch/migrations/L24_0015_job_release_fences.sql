CREATE TABLE l24_job_release_fence_receipts (
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    organization_id uuid NOT NULL,
    job_id uuid NOT NULL REFERENCES l21_brand_jobs(id),
    release_operation_id uuid NOT NULL,
    binding_hash text PRIMARY KEY CHECK(binding_hash ~ '^[a-f0-9]{64}$'),
    held_until timestamptz NOT NULL,
    preview boolean NOT NULL,
    physical_operation_id text CHECK(length(physical_operation_id) BETWEEN 1 AND 100),
    retained_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    retry_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    acknowledged_at timestamptz,
    CHECK (NOT preview OR physical_operation_id IS NULL)
);
CREATE INDEX l24_job_release_ack_due ON l24_job_release_fence_receipts(retry_at) WHERE acknowledged_at IS NULL;

CREATE FUNCTION l24_assert_job_release_cutoff() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF clock_timestamp()>=NEW.held_until THEN
        RAISE EXCEPTION 'Job release custody fence expired' USING ERRCODE='55P03';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER l24_job_release_commit_cutoff
 AFTER INSERT ON l24_job_release_fence_receipts DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION l24_assert_job_release_cutoff();
