CREATE TABLE l22_search_publications (
    occurrence_id uuid PRIMARY KEY,
    listing_id uuid NOT NULL,
    published_at timestamptz NOT NULL,
    publication jsonb NOT NULL,
    UNIQUE (listing_id, published_at),
    after_owner uuid,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    targeted_only boolean NOT NULL,
    completed boolean NOT NULL DEFAULT false
);
CREATE INDEX l22_search_publications_due ON l22_search_publications(next_attempt_at, occurrence_id)
    WHERE NOT completed;
CREATE INDEX l22_search_publication_owners ON l22_saved_searches(owner_id, eligible_at)
    WHERE state='saved' AND alerts_enabled;
