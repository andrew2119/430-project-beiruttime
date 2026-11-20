-- Eligibility upserts the binding on every publication check. A binding-only
-- retry must not enter photo tracking or compare the private byte column.
CREATE FUNCTION identity_listing_photo_scope_changed(previous jsonb, current_binding jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM unnest(ARRAY['actor_id','organization_id','watch_id','identity_digest','expected_revision']) AS binding_key(key)
        WHERE previous->binding_key.key IS DISTINCT FROM current_binding->binding_key.key
    );
$$;

DROP TRIGGER identity_listing_photo_generation ON l02_listing_reviews;

CREATE TRIGGER identity_listing_photo_insert
BEFORE INSERT ON l02_listing_reviews
FOR EACH ROW WHEN (NEW.photo IS NOT NULL)
EXECUTE FUNCTION identity_track_listing_photo();

CREATE TRIGGER identity_listing_photo_rebind
BEFORE UPDATE OF binding ON l02_listing_reviews
FOR EACH ROW WHEN (
    identity_listing_photo_scope_changed(OLD.binding, NEW.binding)
)
EXECUTE FUNCTION identity_track_listing_photo();

CREATE TRIGGER identity_listing_photo_update
BEFORE UPDATE OF photo, proof ON l02_listing_reviews
FOR EACH ROW WHEN (
    NOT identity_listing_photo_scope_changed(OLD.binding, NEW.binding)
    AND (OLD.proof->>'evidence_ref' IS DISTINCT FROM NEW.proof->>'evidence_ref'
         OR OLD.photo IS DISTINCT FROM NEW.photo)
)
EXECUTE FUNCTION identity_track_listing_photo();
