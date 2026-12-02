-- Story runs of the demo Lab: each run also gets its own made-up dealer business, with its staff person as the one
-- member, so the run's watches can be listed under it. Add-only: one new table, no existing row or column changes,
-- and running it again changes nothing. The business and membership rows are ordinary rows of the business and
-- membership tables (made by the run start, in the run's own transaction); this table only records which ones belong
-- to which run, so entry and the setup step can tell a run's business from any other. No foreign keys to the other
-- modules' tables: those migrate under their own ledger, and a run's rows are written together in one transaction.
CREATE TABLE IF NOT EXISTS identity_demo_run_businesses (
 run text PRIMARY KEY REFERENCES identity_demo_runs(run),
 business_id uuid NOT NULL UNIQUE,
 membership_id uuid NOT NULL UNIQUE
);
