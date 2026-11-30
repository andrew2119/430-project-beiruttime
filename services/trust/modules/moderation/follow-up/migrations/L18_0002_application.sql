ALTER TABLE moderation_cases ADD COLUMN decision_revision integer;
CREATE TABLE moderation_applications (
 event_id uuid PRIMARY KEY,
 case_id uuid NOT NULL REFERENCES moderation_cases(id),
 producer text NOT NULL,
 receipt jsonb NOT NULL,
 result jsonb NOT NULL,
 acknowledged_at timestamptz NOT NULL DEFAULT now()
);
