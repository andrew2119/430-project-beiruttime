ALTER TABLE identity_l19_possession_photos ADD COLUMN submitted_at timestamptz;

UPDATE identity_l19_possession_photos f
SET submitted_at=f.created_at
WHERE EXISTS (
    SELECT 1 FROM identity_l19_possession_receipts r
    WHERE r.subject_id=f.subject_id AND r.result->>'listing_id'=f.listing_id::text
    AND r.result->>'challenge_id'=f.challenge_id::text AND r.result->>'state'='pending'
    AND r.result->>'submitted_at' IS NOT NULL
);

CREATE INDEX identity_possession_submissions_listing
ON identity_l19_possession_photos(listing_id,id) WHERE submitted_at IS NOT NULL;
