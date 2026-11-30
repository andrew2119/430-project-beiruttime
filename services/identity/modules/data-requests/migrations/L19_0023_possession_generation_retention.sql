-- Read historical facts by photo generation, independent of the current listing challenge.
CREATE VIEW identity_data_possession_history AS
SELECT f.id AS photo_id,
       f.final_review_at IS NOT NULL OR f.retained_for_case OR r.photo_id IS NOT NULL AS needs_review,
       CASE WHEN r.active_case IS FALSE AND NOT f.retained_for_case
                 AND f.final_review_at=r.final_review_at
                 AND r.final_review_at BETWEEN f.created_at AND statement_timestamp()
            THEN r.final_review_at END AS closed_review_at,
       coalesce(r.assignment_revision,r.revision) AS revision,
       r.sha256=encode(sha256(f.content),'hex') AS matches_content
FROM identity_l19_possession_photos f
LEFT JOIN identity_possession_retention r ON r.photo_id=f.id;
