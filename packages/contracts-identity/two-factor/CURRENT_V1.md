# Two-factor current operations, version 1

All endpoints are private, authenticated internal operations. The identity runtime composes this additive module; it must not expose internal recovery or acknowledgement endpoints to ordinary sessions. The browser uses its same-origin authenticated route adapter. No endpoint is registered by this module alone.

Commands use `current.py`; operation lookup uses the same current identity and organization checks as writes. Results use `current.ts`. An operation identifier is immutable within a subject and stores an encrypted result. Secret-bearing receipts require the issuing session and current factor generation; reset and replacement enrollment invalidate earlier private results. Lookup binds the original actor, organization, action, record and revision rather than caller-selected scope. Identical retries return that result after current authority is checked; changed payloads conflict. Unknown lookup is unavailable, never success. After acknowledged recovery, its pending receipt resolves to sign-in required with the current revision for an authorized fresh session. Error codes are `denied`, `stale_revision`, `conflict`, `invalid_proof`, `expired`, `try_later`, `unavailable`. Uncertain transport returns pending and retries the original identifier.

Enrollment expires after ten minutes and does not enable a factor until a six-digit TOTP confirms it. TOTP uses a 30-second step with one step of clock tolerance, accepting a step only once, including enrollment. Numeric Arabic forms normalize without changing the code. Ten random recovery codes are delivered only through private encrypted operation results; only keyed digests are retained in factor records. Secret encryption authenticates the subject as additional data. Keys are supplied by the identity runtime and never stored here.

Proofs expire after five minutes, strictly at equality. A proof binds actor, current session, organization, sensitive action, record identifier and exact record revision. Consume is one-use and must be called by the authenticated protected-operation producer, with its current capability and revision checks. A consumer must serialize consume with its own durable action receipt; retry its original operation after uncertainty. No projection grants execution permission. This module never changes payout recipients or verifies them.

Authority is a current provider result, bounded by the runtime to a finite timeout. It checks active identity, session, selected business membership, exact record permission, assignment, independence and source revision. It returns false for missing facts. Enrollment and recovery require recent current-password proof. Recovery additionally requires two distinct independently authorized controllers, neither the subject, and an exact case binding. Controller authorization is resolved by the provider, never accepted from request fields. Reset clears the factor and proofs, queues a stable session-revocation reference, and remains pending until the identity producer acknowledges durable revocation of every session and refresh family. Old sessions cannot enroll during pending recovery. Acknowledgement requires the authenticated identity producer and exact reference. New enrollment requires a new signed-in session after acknowledgement. Replacement enrollment of an enabled factor is refused; factor changes use controlled recovery and revoke sessions.

Private results, TOTP, codes, keys and enrollment secrets must be excluded from events, logs, previews, browser persistence and shared query caches. Responses require `Cache-Control: no-store`. Clear mounted private state on access-fingerprint changes. Operation lookup is a private recovery channel for a lost response, never public evidence.

The durable local repository is an executable provider fixture; the service-owned database adapter and additive migration retain encrypted state, stable receipts and a revocation outbox atomically.

## Connected routes

Inside the identity service, `current.py` supplies the provider once `BT_TWO_FACTOR_KEY` holds 32 random bytes in base64; without it every call answers unavailable.
`GET /v1/two-factor` returns the signed-in account's own schema, revision and state.
`POST /v1/two-factor` runs `enroll`, `confirm` and `prove` for the signed-in account; the actor and session always come from the bearer token, never the body.
`enroll` and `prove` check the current password again in the same request, under the same admission limits as reauthentication; a missing or wrong password is `invalid_proof`.
`prove` is accepted only for `seller_payout`, only with no organization, and only while the account holds a current private seller grant.
`recover` and `revoke_ack` are refused: controlled recovery has no connected controllers yet.

`POST /internal/v1/two-factor/consume` takes `operation_id`, `record_id`, `record_revision` and `proof_id`.
It needs the person's bearer token and an orders service token in `X-Service-Authorization`, signed with the service key and checked against identity's service public key; without that key it answers unavailable.
It spends the proof once, for the same person and session, and only when the record and revision match what the proof was issued for.
A retry of the same consume operation returns its stored receipt; a second consume of a spent proof, an expired proof or a proof for another record is refused.
Every call is capped at eight seconds, which covers the password check and the repository's own four second bound.

Status mapping: `denied` is 403, `stale_revision` and `conflict` are 409, `invalid_proof` and `expired` are 422, `try_later` is 429, and everything else is 503 `unavailable`.
Business payout, privileged review and factor change proofs, controlled recovery and session-revocation delivery remain closed.
