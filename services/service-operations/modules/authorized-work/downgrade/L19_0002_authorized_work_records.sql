-- Downgrade for migrations/L19_0002_authorized_work_records.sql, run by the database owner in one transaction
-- before the module folder is removed from the image.
-- Run it only while taking the whole release back: this release reads these tables, so they are never
-- dropped under the current image.
-- It drops only the three tables that migration created and removes only that migration's own ledger row,
-- so the runtime's ledger check matches the image without this module.
BEGIN;
SELECT pg_advisory_xact_lock(1920261104);
DROP TABLE IF EXISTS l19_authorized_work_jobs;
DROP TABLE IF EXISTS l19_authorized_work_rejections;
DROP TABLE IF EXISTS l19_authorized_work_operations;
DELETE FROM migration_ledger WHERE step_id = 'L19.authorized-work/L19_0002_authorized_work_records.sql';
COMMIT;
