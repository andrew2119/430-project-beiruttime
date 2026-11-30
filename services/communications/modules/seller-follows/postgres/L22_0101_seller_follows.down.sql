-- Downgrade of L22_0101_seller_follows.sql: removes only the three tables it created and its own ledger row.
-- Run once with the database owner, in one transaction:
-- psql -1 -v ON_ERROR_STOP=1 -f L22_0101_seller_follows.down.sql
SELECT pg_advisory_xact_lock(1920261104);
DROP TABLE IF EXISTS l22_follow_notices, l22_follow_operations, l22_follows;
DELETE FROM migration_ledger WHERE step_id = 'L22.seller-follows/L22_0101_seller_follows.sql';
