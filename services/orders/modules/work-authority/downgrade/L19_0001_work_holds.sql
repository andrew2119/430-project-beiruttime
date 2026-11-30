-- Downgrade for migrations/L19_0001_work_holds.sql, run by the database owner in one transaction
-- after the Orders service is stopped and before the earlier Orders code starts.
-- It drops only the table that migration created and removes only that migration's own ledger row,
-- so the runtime's ledger check matches the image without this module.
BEGIN;
SELECT pg_advisory_xact_lock(1920261104);
DROP TABLE IF EXISTS l19_order_work_holds;
DELETE FROM migration_ledger WHERE step_id = 'L19.work-authority/L19_0001_work_holds.sql';
COMMIT;
