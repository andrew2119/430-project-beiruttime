-- Private recipient versions and access decisions; never account numbers, credentials or proof bytes.
CREATE TABLE IF NOT EXISTS l13_payout_recipient_versions (
    scope text NOT NULL CHECK (length(scope) BETWEEN 3 AND 200),
    revision bigint NOT NULL CHECK (revision > 0),
    body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (scope, revision)
);
CREATE TABLE IF NOT EXISTS l13_payout_recipient_audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor text NOT NULL CHECK (length(actor) BETWEEN 1 AND 200),
    scope text NOT NULL CHECK (length(scope) BETWEEN 3 AND 200),
    decision text NOT NULL CHECK (decision ~ '^[a-z_]{1,40}$'),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS l13_payout_recipient_audit_scope ON l13_payout_recipient_audit (scope, created_at);
