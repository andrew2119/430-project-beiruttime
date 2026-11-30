-- Private messages and protected watch photos (census F40).
-- Additive and rerun-safe: every object is created only when missing and nothing existing is altered.
CREATE TABLE IF NOT EXISTS l22_threads (
 id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 160),
 data jsonb NOT NULL,
 -- Display-only labels (watch title, seller name) captured when the conversation opens; never used for access.
 context jsonb NOT NULL DEFAULT '{}'::jsonb,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS l22_members (
 thread text NOT NULL REFERENCES l22_threads(id),
 actor text NOT NULL,
 joined timestamptz NOT NULL,
 left_at timestamptz,
 organization text,
 PRIMARY KEY (thread, actor, joined),
 CHECK (left_at IS NULL OR left_at > joined)
);
CREATE INDEX IF NOT EXISTS l22_members_actor ON l22_members (actor, thread);
CREATE TABLE IF NOT EXISTS l22_photos (
 id uuid PRIMARY KEY,
 thread text NOT NULL REFERENCES l22_threads(id),
 actor text NOT NULL,
 bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 5242880),
 width integer NOT NULL CHECK (width > 0),
 height integer NOT NULL CHECK (height > 0),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS l22_messages (
 thread text NOT NULL REFERENCES l22_threads(id),
 sequence integer NOT NULL CHECK (sequence > 0),
 actor text NOT NULL,
 body text NOT NULL CHECK (length(body) <= 4000),
 photo uuid REFERENCES l22_photos(id),
 sent timestamptz NOT NULL,
 PRIMARY KEY (thread, sequence),
 CHECK (photo IS NOT NULL OR length(btrim(body)) > 0)
);
CREATE TABLE IF NOT EXISTS l22_receipts (
 thread text NOT NULL REFERENCES l22_threads(id),
 actor text NOT NULL,
 operation text NOT NULL,
 digest text NOT NULL,
 result jsonb NOT NULL,
 organization text NOT NULL,
 kind text NOT NULL,
 PRIMARY KEY (thread, actor, operation)
);
CREATE TABLE IF NOT EXISTS l22_blocks (
 thread text NOT NULL REFERENCES l22_threads(id),
 actor text NOT NULL,
 target text NOT NULL,
 PRIMARY KEY (thread, actor, target)
);
CREATE TABLE IF NOT EXISTS l22_markers (
 thread text NOT NULL REFERENCES l22_threads(id),
 actor text NOT NULL,
 sequence integer NOT NULL CHECK (sequence >= 0),
 PRIMARY KEY (thread, actor)
);
CREATE TABLE IF NOT EXISTS l22_reports (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 thread text NOT NULL REFERENCES l22_threads(id),
 actor text NOT NULL,
 sequence integer NOT NULL,
 kind text NOT NULL CHECK (kind IN ('report', 'appeal')),
 reason text NOT NULL,
 state text NOT NULL DEFAULT 'pending',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS l22_delivery (
 thread text NOT NULL REFERENCES l22_threads(id),
 actor text NOT NULL,
 value text NOT NULL,
 saved timestamptz NOT NULL,
 PRIMARY KEY (thread, actor)
);
