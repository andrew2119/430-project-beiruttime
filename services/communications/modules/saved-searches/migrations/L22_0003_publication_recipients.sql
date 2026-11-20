CREATE TABLE l22_search_publication_recipients (
    occurrence_id uuid NOT NULL REFERENCES l22_search_publications (occurrence_id),
    owner_id uuid NOT NULL,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (occurrence_id, owner_id)
);

CREATE INDEX l22_search_publication_recipients_due
    ON l22_search_publication_recipients (next_attempt_at, occurrence_id, owner_id);
