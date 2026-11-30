-- Listing questions: new tables only. Nothing here reads, alters or removes an existing table or row.
CREATE TABLE IF NOT EXISTS l18_questions (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 200),
  listing text NOT NULL CHECK (length(listing) BETWEEN 1 AND 200),
  watch text NOT NULL CHECK (length(watch) BETWEEN 1 AND 200),
  author text NOT NULL,
  seller text NOT NULL,
  question text NOT NULL CHECK (length(question) BETWEEN 1 AND 2000),
  normalized text NOT NULL,
  answer text CHECK (answer IS NULL OR length(answer) BETWEEN 1 AND 2000),
  state text NOT NULL CHECK (state IN ('published', 'held', 'reported', 'hidden')),
  revision integer NOT NULL CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS l18_questions_public ON l18_questions (listing, watch, state, id);

CREATE TABLE IF NOT EXISTS l18_question_receipts (
  operation text PRIMARY KEY CHECK (length(operation) BETWEEN 1 AND 200),
  binding text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS l18_question_reports (
  operation text PRIMARY KEY CHECK (length(operation) BETWEEN 1 AND 200),
  question text NOT NULL REFERENCES l18_questions (id),
  reporter text NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS l18_question_reports_reporter ON l18_question_reports (question, reporter);
CREATE INDEX IF NOT EXISTS l18_question_reports_recent ON l18_question_reports (question, created_at DESC, operation DESC);

CREATE TABLE IF NOT EXISTS l18_question_appeals (
  operation text PRIMARY KEY CHECK (length(operation) BETWEEN 1 AND 200),
  question text NOT NULL REFERENCES l18_questions (id),
  actor text NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS l18_question_appeals_recent ON l18_question_appeals (question, created_at DESC, operation DESC);

CREATE TABLE IF NOT EXISTS l18_question_audit (
  operation text PRIMARY KEY CHECK (length(operation) BETWEEN 1 AND 200),
  actor text NOT NULL,
  question text NOT NULL REFERENCES l18_questions (id),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS l18_question_outbox (
  operation text PRIMARY KEY CHECK (length(operation) BETWEEN 1 AND 200),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
