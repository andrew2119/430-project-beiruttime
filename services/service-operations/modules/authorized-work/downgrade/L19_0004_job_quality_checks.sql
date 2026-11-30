-- Downgrade for migrations/L19_0004_job_quality_checks.sql, run by the database owner in one transaction
-- before an image without that migration starts.
-- Run it only while taking the whole release back: this release reads this table, so it is never dropped
-- under the current image.
-- It drops only the table that migration created, with the checks recorded in it, and removes only that
-- migration's own ledger row. Work records are untouched.
BEGIN;
SELECT pg_advisory_xact_lock(1920261104);
DROP TABLE IF EXISTS l19_authorized_work_checks;
DELETE FROM migration_ledger WHERE step_id = 'L19.authorized-work/L19_0004_job_quality_checks.sql';
COMMIT;
