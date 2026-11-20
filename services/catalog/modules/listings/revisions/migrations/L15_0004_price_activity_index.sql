CREATE INDEX catalog_listing_price_activity ON outbox (
    (envelope->>'subject'), (((envelope->'data'->>'revision')::bigint)), event_id
) WHERE destination='communications-saved-watches'
    AND envelope->>'type'='catalog.listing.price-changed.v1';

CREATE INDEX catalog_saved_search_publication_occurrence ON outbox (
    (envelope->'data'->>'occurrence_id')
) WHERE destination='communications-saved-searches'
    AND envelope->>'type'='catalog.saved-search-publication.v1';
