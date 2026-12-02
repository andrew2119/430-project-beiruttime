-- Story runs of the demo Lab: each run is one more sample set of fresh people, made when the presenter starts
-- the story. Add-only: two new tables, no existing row or column changes, and running it again changes nothing.
-- The deploy seed's ownership record cannot be written by the running site, so a run keeps its own record here:
-- the run, and for each person the run made, the account's id and role. Entry signs in only an account named here.
CREATE TABLE IF NOT EXISTS identity_demo_runs (
 run text PRIMARY KEY CHECK(run ~ '^run-[0-9a-f]{8}$'),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS identity_demo_run_accounts (
 account_id uuid PRIMARY KEY REFERENCES identity_accounts(id),
 run text NOT NULL REFERENCES identity_demo_runs(run),
 role text NOT NULL CHECK(role IN ('buyer','seller','rival','staff')),
 UNIQUE(run, role)
);
