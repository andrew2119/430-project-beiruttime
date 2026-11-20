CREATE TABLE identity_detached_listing_photos (
    photo_id uuid PRIMARY KEY,
    listing_id uuid NOT NULL,
    binding jsonb NOT NULL,
    proof jsonb,
    photo bytea NOT NULL,
    reviewed_at timestamptz
);
CREATE INDEX identity_detached_listing_photos_scope
ON identity_detached_listing_photos ((binding->>'actor_id'), (binding->>'organization_id'), photo_id);

-- Only authorized retention writes a tombstone. Listing edits detach intact generations.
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
          AND a.revision=(OLD.proof->>'revision')::bigint
          AND a.created_at >= (OLD.proof->>'submitted_at')::timestamptz;
    END IF;
    IF TG_OP='DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER identity_listing_photo_detach BEFORE DELETE ON l02_listing_reviews
FOR EACH ROW EXECUTE FUNCTION identity_track_listing_photo();
