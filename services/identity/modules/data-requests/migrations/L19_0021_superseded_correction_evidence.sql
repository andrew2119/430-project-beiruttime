ALTER TABLE identity_private_evidence_generations ADD COLUMN superseded_at timestamptz;

-- Use the first replacement submission so later retries and revisions cannot extend retention.
WITH submissions AS (
    SELECT application_id, submission_revision,
           lead(submitted_at) OVER (PARTITION BY application_id ORDER BY submission_revision) AS replacement_at
    FROM identity_private_evidence_generations
)
UPDATE identity_private_evidence_generations g
SET superseded_at=s.replacement_at
FROM submissions s
WHERE g.application_id=s.application_id AND g.submission_revision=s.submission_revision
  AND g.state='correction' AND s.replacement_at IS NOT NULL;

CREATE INDEX identity_private_evidence_supersession_expiry
    ON identity_private_evidence_generations(superseded_at) WHERE superseded_at IS NOT NULL;

CREATE FUNCTION identity_supersede_correction_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE identity_private_evidence_generations
    SET superseded_at=NEW.submitted_at
    WHERE application_id=NEW.application_id AND submission_revision<NEW.submission_revision
      AND state='correction' AND superseded_at IS NULL;
    RETURN NEW;
END;
$$;
CREATE TRIGGER identity_supersede_correction_evidence AFTER INSERT ON identity_private_evidence_generations
FOR EACH ROW EXECUTE FUNCTION identity_supersede_correction_evidence();
