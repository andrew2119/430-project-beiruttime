-- Expiry ends the freshness of the fact, but only a newer source decision closes its hold.
CREATE OR REPLACE FUNCTION identity_data_object_has_hold(object_source text, object_key uuid, digest text)
RETURNS boolean LANGUAGE sql VOLATILE AS $$
    SELECT EXISTS (
        SELECT 1 FROM identity_data_source_authority a
        WHERE a.source=object_source AND a.object_id=object_key
        AND a.body::jsonb->>'sha256'=digest AND a.body::jsonb->>'decision'='retain'
    );
$$;

CREATE INDEX identity_data_source_open_holds
ON identity_data_source_authority(source,object_id)
WHERE body::jsonb->>'decision'='retain';
