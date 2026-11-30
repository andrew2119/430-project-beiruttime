CREATE TABLE IF NOT EXISTS l22_saves (
  owner TEXT NOT NULL, watch TEXT NOT NULL, revision BIGINT NOT NULL,
  saved INTEGER NOT NULL, alerts TEXT NOT NULL, PRIMARY KEY(owner,watch));

CREATE TABLE IF NOT EXISTS l22_operations (
  owner TEXT NOT NULL, operation TEXT NOT NULL, request TEXT NOT NULL,
  result TEXT NOT NULL, PRIMARY KEY(owner,operation));

CREATE TABLE IF NOT EXISTS l22_sources (
  watch TEXT PRIMARY KEY, revision BIGINT NOT NULL, snapshot TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS l22_outbox (
  notice_id TEXT PRIMARY KEY, owner TEXT NOT NULL, watch TEXT NOT NULL,
  kind TEXT NOT NULL, source_revision BIGINT NOT NULL, save_revision BIGINT NOT NULL,
  occurred_at TEXT NOT NULL, scheduled_end TEXT, sample INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0, attempted_at TEXT NOT NULL DEFAULT '');

CREATE INDEX IF NOT EXISTS l22_pending_alerts ON l22_outbox(delivered,attempts,attempted_at,notice_id);

CREATE TABLE IF NOT EXISTS l22_observed_sources (
  watch TEXT PRIMARY KEY, revision BIGINT NOT NULL, snapshot TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS l22_ending_subscriptions (
  owner TEXT NOT NULL, watch TEXT NOT NULL, since_revision BIGINT NOT NULL,
  PRIMARY KEY(owner,watch));

CREATE TABLE IF NOT EXISTS l22_alert_subscriptions (
  owner TEXT NOT NULL, watch TEXT NOT NULL, kind TEXT NOT NULL,
  since_revision BIGINT NOT NULL, source_revision BIGINT NOT NULL, snapshot TEXT NOT NULL,
  PRIMARY KEY(owner,watch,kind));

CREATE TABLE IF NOT EXISTS l22_recovery (
  notice_id TEXT PRIMARY KEY REFERENCES l22_outbox(notice_id),
  operator TEXT NOT NULL, escalation_operator TEXT NOT NULL, next_action TEXT NOT NULL,
  held_at TEXT NOT NULL, response_due TEXT NOT NULL, escalate_at TEXT NOT NULL,
  responded_at TEXT, escalated_at TEXT, state TEXT NOT NULL, revision BIGINT NOT NULL);

CREATE TABLE IF NOT EXISTS l22_reconciliation (
  actor TEXT NOT NULL, operation TEXT NOT NULL, request TEXT NOT NULL, result TEXT NOT NULL,
  PRIMARY KEY(actor,operation));

CREATE TABLE l22_watch_invalidations (
  watch text PRIMARY KEY,
  revision bigint NOT NULL CHECK (revision > 0)
);

CREATE TABLE l22_watch_notices (
  notice_id text PRIMARY KEY,
  owner text NOT NULL,
  payload jsonb NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX l22_watch_notices_owner ON l22_watch_notices(owner, delivered_at DESC, notice_id);

CREATE INDEX l22_watch_subscribers ON l22_saves(watch,owner) WHERE saved=1;

CREATE TABLE l22_watch_occurrences (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  watch text NOT NULL,
  kind text NOT NULL,
  event_id text NOT NULL,
  payload jsonb NOT NULL,
  scheduled_end text,
  after_owner text NOT NULL DEFAULT '',
  completed boolean NOT NULL DEFAULT false,
  UNIQUE (watch,kind,event_id)
);
CREATE INDEX l22_watch_occurrence_work ON l22_watch_occurrences(id) WHERE NOT completed;
CREATE INDEX l22_watch_alert_recipients ON l22_alert_subscriptions(watch,kind,owner);
