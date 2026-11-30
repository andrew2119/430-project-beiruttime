CREATE TABLE l24_service_work_incident_admissions (
    operation_id uuid PRIMARY KEY,
    job_id uuid NOT NULL REFERENCES l21_brand_jobs(id),
    binding jsonb NOT NULL,
    custody_receipt_id text NOT NULL,
    valid_until timestamptz NOT NULL
);
CREATE INDEX l24_service_work_incident_admissions_expiry ON l24_service_work_incident_admissions(valid_until);
