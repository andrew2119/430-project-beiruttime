ALTER TABLE eligibility_consent_assignments
 ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 ADD COLUMN quote_id uuid,
 ADD COLUMN brand_approver_id uuid;
CREATE UNIQUE INDEX eligibility_one_current_reviewer
 ON eligibility_consent_assignments(consent_id) WHERE revoked_at IS NULL;
