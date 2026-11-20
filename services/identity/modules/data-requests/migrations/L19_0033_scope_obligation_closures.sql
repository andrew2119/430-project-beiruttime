-- Keep pending deletions in the original scope behind the same closure deadline.
CREATE FUNCTION identity_data_request_stamp(value timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT replace(to_char(value AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                   '.000000Z', 'Z');
$$;

CREATE FUNCTION identity_extend_scoped_deletions(request_scope text, origin text, deadline timestamptz)
RETURNS void LANGUAGE sql AS $$
    UPDATE identity_data_requests
    SET body=(body::jsonb || jsonb_build_object(
        'due_at', identity_data_request_stamp(deadline),
        'revision', (body::jsonb->>'revision')::bigint+1
    ))::text
    WHERE scope=request_scope AND id<>origin
      AND body::jsonb->>'kind'='delete'
      AND body::jsonb->>'_identity_removal' IS DISTINCT FROM 'settled'
      AND coalesce(body::jsonb#>>'{domains,identity,state}', '') NOT IN ('deleted','redacted')
      AND (body::jsonb->>'due_at')::timestamptz < deadline;
$$;

CREATE FUNCTION identity_record_scope_obligation_closure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    receipt jsonb := NEW.body::jsonb;
    request_scope text;
    prior jsonb;
BEGIN
    IF receipt->>'obligations_closed_at' IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT scope,body::jsonb->'domains'->(receipt->>'domain')
    INTO request_scope,prior
    FROM identity_data_requests WHERE id=NEW.operation AND body::jsonb->>'kind'='delete';
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(prior->'reasons') AS reason(value)
               WHERE value<>'audit' AND NOT (receipt->'reasons' ? value)) THEN
        PERFORM identity_extend_scoped_deletions(request_scope, NEW.operation,
            (receipt->>'obligations_closed_at')::timestamptz + interval '720 hours');
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER identity_record_scope_obligation_closure
AFTER INSERT ON identity_data_inbox
FOR EACH ROW EXECUTE FUNCTION identity_record_scope_obligation_closure();

-- Recover closures already acknowledged before upgrade. An unqualified failure
-- preserves the previous obligation snapshot and is skipped in this history.
WITH history AS (
    SELECT r.scope,i.operation,i.body::jsonb AS receipt,
           lag(i.body::jsonb->'reasons') OVER (
               PARTITION BY i.operation,i.body::jsonb->>'domain'
               ORDER BY (i.body::jsonb->>'source_revision')::bigint
           ) AS prior_reasons
    FROM identity_data_inbox i JOIN identity_data_requests r ON r.id=i.operation
    WHERE r.body::jsonb->>'kind'='delete'
      AND (i.body::jsonb->>'state'<>'failed' OR i.body::jsonb->>'obligations_closed_at' IS NOT NULL)
), deadlines AS (
    SELECT scope,max((receipt->>'obligations_closed_at')::timestamptz + interval '720 hours') AS deadline
    FROM history
    WHERE receipt->>'obligations_closed_at' IS NOT NULL
      AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(prior_reasons) AS reason(value)
                  WHERE value<>'audit' AND NOT (receipt->'reasons' ? value))
    GROUP BY scope
)
SELECT identity_extend_scoped_deletions(scope,'',deadline) FROM deadlines;
