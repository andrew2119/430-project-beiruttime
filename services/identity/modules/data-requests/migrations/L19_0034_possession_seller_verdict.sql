ALTER TABLE identity_l19_possession ADD COLUMN seller_review jsonb;

ALTER TABLE identity_data_possession_reviews
    ADD COLUMN assignment_revision bigint CHECK(assignment_revision>0),
    ADD COLUMN verdict_revision bigint CHECK(verdict_revision>0);
