ALTER TABLE l02_listing_review_audit ADD COLUMN photo_id uuid;
ALTER TABLE l02_listing_review_audit ALTER COLUMN created_at SET DEFAULT clock_timestamp();

-- Preserve legacy dates only where the existing submission and revision identify
-- one audit entry. An unbound historical verdict cannot authorize removal.
WITH matches AS (
    SELECT r.photo_id, min(a.id) AS audit_id
    FROM l02_listing_reviews r
    JOIN l02_listing_review_audit a ON a.listing_id=r.listing_id AND a.action='decide'
        AND a.revision=(r.proof->>'revision')::bigint
        AND a.created_at >= (r.proof->>'submitted_at')::timestamptz
    WHERE r.photo_id IS NOT NULL AND r.proof->>'evidence_ref'=r.photo_id::text
    GROUP BY r.photo_id HAVING count(*)=1
)
UPDATE l02_listing_review_audit a SET photo_id=m.photo_id
FROM matches m WHERE a.id=m.audit_id;

CREATE INDEX identity_listing_verdict_generation
ON l02_listing_review_audit(photo_id,revision) WHERE action='decide';

CREATE FUNCTION identity_bind_listing_verdict() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    SELECT r.photo_id INTO NEW.photo_id FROM l02_listing_reviews r
    WHERE r.listing_id=NEW.listing_id
      AND r.proof->>'evidence_ref'=r.photo_id::text
      AND (r.proof->>'revision')::bigint=NEW.revision
    FOR SHARE;
    RETURN NEW;
END;
$$;

CREATE TRIGGER identity_bind_listing_verdict
BEFORE INSERT ON l02_listing_review_audit
FOR EACH ROW WHEN (NEW.action='decide')
EXECUTE FUNCTION identity_bind_listing_verdict();

CREATE OR REPLACE FUNCTION identity_track_listing_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' AND (
        EXISTS (
            SELECT 1 FROM unnest(ARRAY['actor_id','organization_id','watch_id','identity_digest','expected_revision']) AS binding_key(key)
            WHERE OLD.binding->binding_key.key IS DISTINCT FROM NEW.binding->binding_key.key
        ) OR (OLD.proof->>'evidence_ref' IS NOT NULL AND NEW.proof->>'evidence_ref' IS NULL)
    ) THEN
        NEW.photo := NULL;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        IF NEW.photo IS NULL THEN
            NEW.photo_id := NULL;
        ELSIF TG_OP='INSERT' OR NEW.photo IS DISTINCT FROM OLD.photo
            OR NEW.proof->>'evidence_ref' IS DISTINCT FROM OLD.proof->>'evidence_ref' THEN
            NEW.photo_id := coalesce((NEW.proof->>'evidence_ref')::uuid,gen_random_uuid());
            IF TG_OP='UPDATE' AND NEW.photo_id=OLD.photo_id THEN
                RAISE EXCEPTION 'Listing photo generation already exists';
            END IF;
        END IF;
    END IF;
    IF TG_OP IN ('UPDATE','DELETE') AND OLD.photo_id IS NOT NULL
       AND (TG_OP='DELETE' OR OLD.photo_id IS DISTINCT FROM NEW.photo_id)
       AND NOT EXISTS (
           SELECT 1 FROM identity_data_tombstones
           WHERE source='l02_listing_reviews' AND object_id=OLD.photo_id
       ) THEN
        INSERT INTO identity_detached_listing_photos
        SELECT OLD.photo_id, OLD.listing_id, OLD.binding, OLD.proof, OLD.photo, max(a.created_at)
        FROM l02_listing_review_audit a
        WHERE a.listing_id=OLD.listing_id AND a.action='decide'
          AND a.photo_id=OLD.photo_id AND a.revision=(OLD.proof->>'revision')::bigint;
    END IF;
    IF TG_OP='DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;
