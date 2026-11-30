CREATE TABLE l17_records(subject text PRIMARY KEY, body text NOT NULL);
CREATE TABLE l17_receipts(operation text PRIMARY KEY, digest text NOT NULL, body text NOT NULL);
CREATE TABLE l17_history(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, subject text NOT NULL, body text NOT NULL);
CREATE TABLE l17_outbox(operation text PRIMARY KEY, body text NOT NULL, delivered integer NOT NULL DEFAULT 0,
 attempts integer NOT NULL DEFAULT 0, next_at text NOT NULL DEFAULT '');
