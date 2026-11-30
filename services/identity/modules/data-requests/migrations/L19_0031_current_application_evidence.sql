-- Pending applications use their submission revision. Reviewed applications use
-- the generation bound to their latest decision, even after its bytes expire.
CREATE FUNCTION identity_current_application_evidence_complete(application uuid, subject uuid, current_revision integer, current_status text)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT count(DISTINCT e.kind) = 2
    FROM identity_private_evidence e
    WHERE e.application_id=application AND e.subject_id=subject
      AND e.kind IN ('identity', 'possession')
      AND e.submission_revision=(
          SELECT max(g.submission_revision)
          FROM identity_private_evidence_generations g
          WHERE g.application_id=application AND g.submission_revision<=current_revision
            AND (CASE WHEN current_status='pending' THEN g.submission_revision=current_revision
                      ELSE g.decision_application_revision=current_revision END)
      );
$$;

CREATE FUNCTION identity_require_current_application_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status='approved'
       AND (NEW.status,NEW.revision) IS DISTINCT FROM (OLD.status,OLD.revision)
       AND NOT identity_current_application_evidence_complete(OLD.id,OLD.subject_id,OLD.revision,OLD.status) THEN
        RAISE check_violation USING CONSTRAINT='identity_current_application_evidence',
            MESSAGE='Complete evidence is required before approval.';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER identity_require_current_application_evidence
BEFORE UPDATE OF status,revision ON identity_private_applications
FOR EACH ROW EXECUTE FUNCTION identity_require_current_application_evidence();
