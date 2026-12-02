-- Downgrade for migrations/L21_0001_job_authorizations.sql, run by the database owner in one transaction
-- after the Orders service is stopped and before the earlier Orders code starts.
-- It drops only the tables that migration created and removes only that migration's own ledger row,
-- so the runtime's ledger check matches the image without this module.
BEGIN;
SELECT pg_advisory_xact_lock(2120261104);
DROP TABLE IF EXISTS l21_job_recoveries;
DROP TABLE IF EXISTS l21_job_authorizations;
DELETE FROM migration_ledger WHERE step_id = 'L21.brand-jobs/L21_0001_job_authorizations.sql';
COMMIT;
