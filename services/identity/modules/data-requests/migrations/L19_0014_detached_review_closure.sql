ALTER TABLE identity_detached_listing_photos ADD COLUMN closed_at timestamptz;

CREATE TABLE identity_detached_listing_closures (
    operation_id uuid PRIMARY KEY,
    photo_id uuid NOT NULL UNIQUE,
    actor_id uuid NOT NULL REFERENCES identity_accounts(id),
    revision bigint NOT NULL CHECK(revision>0),
    reason text NOT NULL CHECK(length(reason) BETWEEN 10 AND 500),
    closed_at timestamptz NOT NULL
);
