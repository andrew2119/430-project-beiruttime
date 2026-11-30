ALTER TABLE l02_listing_reviews ADD COLUMN photo_id uuid;
UPDATE l02_listing_reviews
SET photo_id=coalesce((proof->>'evidence_ref')::uuid,gen_random_uuid())
WHERE photo IS NOT NULL;
CREATE UNIQUE INDEX identity_listing_photo_generation ON l02_listing_reviews(photo_id);

ALTER TABLE identity_data_tombstones ADD COLUMN organization_id text;
UPDATE identity_data_tombstones t SET organization_id=r.body::jsonb->>'organization_id'
FROM identity_data_requests r WHERE r.id=t.operation_id;

CREATE FUNCTION identity_track_listing_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' AND EXISTS (
        SELECT 1 FROM unnest(ARRAY['actor_id','organization_id','watch_id','identity_digest','expected_revision']) AS binding_key(key)
        WHERE OLD.binding->binding_key.key IS DISTINCT FROM NEW.binding->binding_key.key
    ) THEN
        NEW.photo := NULL;
    END IF;
    IF NEW.photo IS NULL THEN
        NEW.photo_id := NULL;
    ELSIF TG_OP='INSERT' OR NEW.photo IS DISTINCT FROM OLD.photo
        OR (NEW.proof->>'evidence_ref' IS NOT NULL
            AND NEW.proof->>'evidence_ref' IS DISTINCT FROM OLD.proof->>'evidence_ref') THEN
        NEW.photo_id := coalesce((NEW.proof->>'evidence_ref')::uuid,gen_random_uuid());
    END IF;
    IF TG_OP='UPDATE' AND OLD.photo_id IS NOT NULL AND OLD.photo_id IS DISTINCT FROM NEW.photo_id THEN
        INSERT INTO identity_data_tombstones(source,object_id,subject_id,organization_id,removed_at,source_revision)
        VALUES('l02_listing_reviews',OLD.photo_id,(OLD.binding->>'actor_id')::uuid,
               OLD.binding->>'organization_id',now(),coalesce((OLD.proof->>'revision')::bigint,1))
        ON CONFLICT(source,object_id) DO NOTHING;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER identity_listing_photo_generation BEFORE INSERT OR UPDATE OF photo,proof,binding ON l02_listing_reviews
FOR EACH ROW EXECUTE FUNCTION identity_track_listing_photo();
