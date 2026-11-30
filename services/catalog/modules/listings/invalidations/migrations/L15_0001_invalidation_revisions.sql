CREATE TABLE catalog_listing_invalidation_revisions (
    source text NOT NULL,
    revision_stream text NOT NULL,
    resource_key text NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    PRIMARY KEY (source, revision_stream, resource_key)
);
