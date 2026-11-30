CREATE TABLE identity_data_possession_reviews (
 photo_id uuid PRIMARY KEY REFERENCES identity_l19_possession_photos(id) ON DELETE CASCADE,
 reviewer_id uuid NOT NULL REFERENCES identity_accounts(id),
 revision bigint NOT NULL CHECK(revision>0),
 final_review_at timestamptz,
 active_case boolean NOT NULL DEFAULT true
);
CREATE TABLE identity_data_possession_review_commands (
 operation_id uuid PRIMARY KEY,
 actor_id uuid NOT NULL,
 photo_id uuid NOT NULL,
 payload_digest text NOT NULL,
 reason text NOT NULL CHECK(length(reason) BETWEEN 10 AND 500),
 revision bigint NOT NULL CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX identity_data_tombstones_expiry ON identity_data_tombstones(removed_at,source,object_id);
