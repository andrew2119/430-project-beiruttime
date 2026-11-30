-- Downgrade for migrations/L19_0003_service_case_diagnoses.sql, run by the database owner in one transaction
-- before the module folder is removed from the image.
-- Run it only while taking the whole release back: the care directory and the brand assessment pages of
-- this release read this table, so it is never dropped under the current image.
-- It drops only the table that migration created and removes only that migration's own ledger row,
-- so the runtime's ledger check matches the image without this module.
BEGIN;
SELECT pg_advisory_xact_lock(1920261104);
DROP TABLE IF EXISTS service_case_diagnoses;
DELETE FROM migration_ledger WHERE step_id = 'L19.service-cases/L19_0003_service_case_diagnoses.sql';
COMMIT;
