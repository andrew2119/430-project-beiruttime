-- Preserve historical holds even when the earlier review cannot be assigned to an account.
CREATE TABLE identity_data_legacy_possession_holds (
    photo_id uuid PRIMARY KEY REFERENCES identity_l19_possession_photos(id) ON DELETE RESTRICT,
    final_review_at timestamptz
);

INSERT INTO identity_data_legacy_possession_holds(photo_id,final_review_at)
SELECT f.id,greatest(f.final_review_at,r.final_review_at) FROM identity_l19_possession_photos f
LEFT JOIN identity_possession_retention r ON r.photo_id=f.id
WHERE f.retained_for_case OR r.active_case IS TRUE;

CREATE FUNCTION identity_data_active_possession_case(subject uuid)
RETURNS boolean LANGUAGE sql VOLATILE AS $$
    SELECT EXISTS (
        SELECT 1 FROM identity_l19_possession_photos f
        LEFT JOIN identity_data_possession_reviews r ON r.photo_id=f.id
        LEFT JOIN identity_data_legacy_possession_holds h ON h.photo_id=f.id
        WHERE f.subject_id=subject
          AND (h.photo_id IS NOT NULL OR (r.final_review_at IS NOT NULL AND r.active_case))
    );
$$;

CREATE OR REPLACE FUNCTION identity_data_subject_has_hold(subject uuid, organization text)
RETURNS boolean LANGUAGE sql VOLATILE AS $$
    SELECT (organization IS NULL AND identity_data_active_possession_case(subject)) OR EXISTS (
        SELECT 1 FROM identity_data_requests r
        CROSS JOIN LATERAL (SELECT r.body::jsonb AS request) b
        WHERE r.scope=json_build_array(subject::text, subject::text, organization)::text
        AND b.request->>'kind'='delete'
        AND ((b.request->>'due_at')::timestamptz>clock_timestamp()
             OR EXISTS (SELECT 1 FROM jsonb_each(b.request->'domains') AS d(name,receipt)
                        WHERE jsonb_array_length(d.receipt->'reasons')>0)
             OR EXISTS (SELECT 1 FROM unnest(ARRAY['catalog','auction','pricing','orders','eligibility',
                                                   'service-operations','communications','trust']) AS d(name)
                        WHERE coalesce(b.request->'domains'->d.name->>'state','')
                            NOT IN ('deleted','redacted')))
    );
$$;
