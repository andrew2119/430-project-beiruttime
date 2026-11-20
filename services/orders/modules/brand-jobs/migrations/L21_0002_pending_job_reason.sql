ALTER TABLE l21_brand_job_recovery
 ADD COLUMN pending_reason text NOT NULL DEFAULT 'reconcile';
