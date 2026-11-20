CREATE TABLE identity_private_evidence_generations (
    application_id uuid NOT NULL REFERENCES identity_private_applications(id),
    submission_revision integer NOT NULL CHECK(submission_revision > 0),
    submitted_at timestamptz NOT NULL,
    state text NOT NULL DEFAULT 'pending',
    decision_application_revision integer,
    review_revision integer,
    reviewed_at timestamptz,
    PRIMARY KEY(application_id, submission_revision)
);

ALTER TABLE identity_private_evidence ADD COLUMN submission_revision integer;
ALTER TABLE identity_private_evidence ADD FOREIGN KEY(application_id, submission_revision)
    REFERENCES identity_private_evidence_generations(application_id, submission_revision);
CREATE INDEX identity_private_evidence_generation
    ON identity_private_evidence(application_id, submission_revision);
CREATE INDEX identity_private_evidence_generation_expiry
    ON identity_private_evidence_generations(reviewed_at) WHERE state IN ('approved','rejected');

-- Submission receipts and their evidence rows share the transaction timestamp.
INSERT INTO identity_private_evidence_generations(application_id, submission_revision, submitted_at, state)
SELECT a.id, (o.result->'application'->>'revision')::integer,
       (o.result->'application'->>'updated_at')::timestamptz,
       CASE WHEN a.status='pending' AND a.revision=(o.result->'application'->>'revision')::integer
            THEN 'pending' ELSE 'unknown' END
FROM identity_private_operations o
JOIN identity_private_applications a ON a.subject_id=o.subject_id
    AND a.id::text=o.result->'application'->>'id'
WHERE o.result->'application'->>'status'='pending'
ON CONFLICT DO NOTHING;

WITH bindings AS (
    SELECT e.id, min(g.submission_revision) AS revision
    FROM identity_private_evidence e
    JOIN identity_private_evidence_generations g ON g.application_id=e.application_id
        AND g.submitted_at=e.created_at
    GROUP BY e.id HAVING count(*)=1
)
UPDATE identity_private_evidence e SET submission_revision=b.revision
FROM bindings b WHERE e.id=b.id;

-- The first history entry at each decision revision precedes any reassignment.
WITH decisions AS (
    SELECT DISTINCT ON (r.application_id, (o.result->>'application_revision')::integer)
           r.application_id, (o.result->>'application_revision')::integer AS application_revision,
           h.revision, h.state, h.created_at
    FROM l02_private_review_operations o
    JOIN l02_private_reviews r ON r.id::text=o.result->>'id'
    JOIN l02_private_review_history h ON h.review_id=r.id
        AND h.revision=(o.result->>'revision')::integer AND h.state=o.result->>'state'
    ORDER BY r.application_id, (o.result->>'application_revision')::integer, h.revision
), boundaries AS (
    SELECT application_id, submission_revision,
           lead(submission_revision) OVER (PARTITION BY application_id ORDER BY submission_revision) AS next_revision
    FROM identity_private_evidence_generations
), latest AS (
    SELECT DISTINCT ON (b.application_id,b.submission_revision)
           b.application_id,b.submission_revision,d.application_revision,d.revision,d.state,d.created_at
    FROM boundaries b JOIN decisions d ON d.application_id=b.application_id
        AND d.application_revision>b.submission_revision
        AND (b.next_revision IS NULL OR d.application_revision<b.next_revision)
        AND d.state<>'assigned'
    ORDER BY b.application_id,b.submission_revision,d.application_revision DESC
)
UPDATE identity_private_evidence_generations g
SET state=d.state, decision_application_revision=d.application_revision,
    review_revision=d.revision, reviewed_at=d.created_at
FROM latest d WHERE g.application_id=d.application_id AND g.submission_revision=d.submission_revision;

CREATE FUNCTION identity_bind_private_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO identity_private_evidence_generations(application_id,submission_revision,submitted_at)
    SELECT id,revision,updated_at FROM identity_private_applications
    WHERE id=NEW.application_id AND subject_id=NEW.subject_id AND status='pending'
    ON CONFLICT DO NOTHING;
    SELECT revision INTO NEW.submission_revision FROM identity_private_applications
    WHERE id=NEW.application_id AND subject_id=NEW.subject_id AND status='pending';
    RETURN NEW;
END;
$$;
CREATE TRIGGER identity_bind_private_evidence BEFORE INSERT ON identity_private_evidence
FOR EACH ROW EXECUTE FUNCTION identity_bind_private_evidence();

CREATE FUNCTION identity_record_private_evidence_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE identity_private_evidence_generations g
    SET state=NEW.state, decision_application_revision=r.application_revision,
        review_revision=NEW.revision, reviewed_at=NEW.created_at
    FROM l02_private_reviews r JOIN identity_private_applications a
        ON a.id=r.application_id AND a.subject_id=r.applicant_id
    WHERE r.id=NEW.review_id AND r.revision=NEW.revision AND r.state=NEW.state
        AND a.revision=r.application_revision AND a.status=NEW.state
        AND g.application_id=a.id AND g.submission_revision<r.application_revision
        AND (g.decision_application_revision IS NULL OR g.decision_application_revision<r.application_revision)
        AND g.submission_revision=(SELECT max(submission_revision)
            FROM identity_private_evidence_generations WHERE application_id=a.id);
    RETURN NEW;
END;
$$;
CREATE TRIGGER identity_record_private_evidence_review AFTER INSERT ON l02_private_review_history
FOR EACH ROW EXECUTE FUNCTION identity_record_private_evidence_review();
