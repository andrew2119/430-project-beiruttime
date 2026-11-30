-- Reviewer check receipts. A receipt is a warning to read, never a finding.
CREATE TABLE fraud_signal_subjects (
 organization text NOT NULL,
 subject text NOT NULL,
 watch text NOT NULL,
 revision integer NOT NULL CHECK (revision > 0),
 PRIMARY KEY (organization,subject,watch)
);
CREATE TABLE fraud_signal_operations (
 operation text PRIMARY KEY,
 actor text NOT NULL,
 organization text NOT NULL,
 subject text NOT NULL,
 watch text NOT NULL,
 digest text NOT NULL,
 result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fraud_signal_operations_scope ON fraud_signal_operations(organization,subject,watch,created_at DESC,operation);
