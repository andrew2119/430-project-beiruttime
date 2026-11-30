CREATE TABLE IF NOT EXISTS l21_cleaning_quotes (
    quote_id uuid PRIMARY KEY,
    subject_id uuid NOT NULL REFERENCES l21_cleaning_requests(subject_id),
    organization_id uuid NOT NULL,
    request_revision integer NOT NULL CHECK(request_revision > 0),
    quote_revision integer NOT NULL CHECK(quote_revision > 0),
    assessor_id uuid NOT NULL,
    approver_id uuid,
    body jsonb NOT NULL CHECK(jsonb_typeof(body)='object'),
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK(approver_id IS NULL OR approver_id <> assessor_id),
    UNIQUE(subject_id, quote_revision)
);
