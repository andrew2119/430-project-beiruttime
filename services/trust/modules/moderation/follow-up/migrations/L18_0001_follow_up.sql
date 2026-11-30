ALTER TABLE moderation_cases ADD COLUMN responsible_operator uuid;
ALTER TABLE moderation_cases ADD COLUMN next_action text;
ALTER TABLE moderation_cases ADD COLUMN last_progress_at timestamptz;
UPDATE moderation_cases SET last_progress_at=updated_at;
ALTER TABLE moderation_cases ALTER COLUMN last_progress_at SET NOT NULL;
ALTER TABLE moderation_cases ALTER COLUMN last_progress_at SET DEFAULT now();
ALTER TABLE moderation_cases ADD COLUMN first_response_at timestamptz;
