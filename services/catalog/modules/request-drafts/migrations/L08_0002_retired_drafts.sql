-- A retired draft leaves the buyer's draft list and its count. Add-only: the draft row itself is never changed
-- or removed, and it still opens by its own link.
CREATE TABLE l08_retired_drafts (
    draft_id uuid PRIMARY KEY REFERENCES l08_request_drafts(id),
    reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 200),
    retired_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
