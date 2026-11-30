-- Downgrade of L22_0002_saved_searches_present.sql: removes only its own ledger row; the tables belong to L22_0001.
-- Run once with the database owner, in one transaction:
-- psql -1 -v ON_ERROR_STOP=1 -f L22_0002_saved_searches_present.down.sql
SELECT pg_advisory_xact_lock(1920261104);
DELETE FROM migration_ledger WHERE step_id = 'L22.saved-searches/L22_0002_saved_searches_present.sql';
