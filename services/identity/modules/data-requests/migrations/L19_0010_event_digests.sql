CREATE TABLE identity_data_event_digests (
 event_id uuid PRIMARY KEY,
 digest bytea NOT NULL CHECK(octet_length(digest)=32)
);
