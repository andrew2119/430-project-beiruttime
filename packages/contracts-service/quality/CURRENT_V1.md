# Current quality v1

Private operations: `POST /internal/v1/quality/records`, `GET /internal/v1/quality/operations/{operation_id}`, `GET /internal/v1/quality/jobs/{job_id}/current`.

The authenticated adapter supplies current identity, selected business, job assignment, qualification, exact accepted scope, completed work, canonical watch commitment, retained quote/policy, custody, held payment and incidents. Request fields never supply authority. Reads and duplicate lookups require fresh permission and matching job/business scope. Calls have a finite timeout; unavailable authority returns pending/unavailable, never a pass. The authority snapshot is valid on the half-open interval checked_at through valid_until. All instants are authoritative UTC.

The immutable command binds the operation, actor, business, job/watch, scope/work/assignment revision and retained quote/policy. A retry uses the identical command and operation. Conflicting reuse returns conflict. A stale quality revision or source revision requires reload. Missing required completed lines blocks readiness. Each required accepted line records actual applicable tests, final condition, fit and returned links/parts, including a reason when a check is inapplicable. Any unsatisfactory check records rework. A later successful check requires a new operation and current work revision. Assessment, approval and quality require three distinct qualified people; quality also excludes all performers. Platform coverage obeys the same independence rules. Only brand/dealer jobs are supported; no private-sale inspection is synthesized.

A satisfactory record is only a quality result. Current handover permission additionally rechecks all source bindings, accepted work, custody, payment, exclusive commitment and loss/damage holds. It cannot release funds, create receipt or publish service history.

Records and actual readings are private. No public previews, logs, events or evidence bytes contain them. No file-upload operation is exposed. The receipt and minimal invalidation event commit atomically. Operation lookup recovers a lost response without another result. Unknown operations are unavailable, never successful. The local persistence adapter exercises the same domain rules; production uses the registered PostgreSQL repository and authenticated current source adapters.

Accepted-line reads use `GET /internal/v1/quality/jobs/{job_id}/lines?offset=…&limit=5` with a server-authoritative total, revision-bound line identifiers and required test keys. Every page rechecks current permission and the same source bindings; mismatches require reload. Pages contain at most five lines. Authorized work supports up to 100 accepted lines. Send record submissions as compact UTF-8 JSON within the 32 MiB request limit. The private view retains visited findings in memory and submits only after every required line is present and complete. Page failures retain findings and offer the same page read again. The service exposes this bounded line read alongside the current-record producer.

The service mounts these operations through its registered PostgreSQL module. Acknowledged records, operation results and a minimal outbox entry share a transaction. The transaction locks the local authorized-work row and checks its revision and pause state before acknowledging a new result. Source failure records a responsible actor, retry action, review deadline and escalation deadline durably; it cannot turn a retained acknowledgement into current preservation evidence. A terminal operation acknowledgement remains unchanged while its follow-up is retained separately.

The current producer also reads the signed Orders commitment and financial readiness for the bound order. The order, watch, business and retained quote must agree with the review scope. A pending financial movement or an inactive commitment prevents a current satisfactory acknowledgement.

Quality requires current job, quote, scope, assignment, qualification, independence, commitment, incident and payment facts plus the order and bound custody receipt IDs and revision. The `quality_job_authority` composition dependency supplies these facts when its producer is available. Quality reads completed observations from a read-only local authorized-work snapshot bound to the current review scope. The reviewer uses independent review authority. Progress submission requires a current performer assignment. The custody adapter matches the signed job assignment against the audited Orders read of the latest `CustodyReceipt`, including its ID, order, business, revision and received time. The reviewer needs a current custody read grant. A verified assigned reviewer can retain a pending operation when a downstream read fails. If neither authority read can verify the reviewer assignment, submission returns a retryable error without reserving the operation reference.

The current-record response exports `actual_receipt_preserved`, `current_checks_preserved` and `custody_preserved` only after loading an acknowledged satisfactory operation and successfully rechecking all current bindings and checks. Pending, stale, rework and unconfirmed custody cannot export successful preservation evidence.

Current Orders authority must explicitly report authorized work for the review scope. Quality also requires an unpaused local work record and complete observations. Withdrawal of work authorization or a durable local incident pause blocks a new acknowledgement and live preservation evidence.

Retries within the same outage retain its review and escalation deadlines. A later outage after recovery opens a follow-up with fresh deadlines under the original operation reference.

Quality requires matching test, fit and returned-parts findings from current acknowledged work, including the job source revision. The reviewer records the findings and independently evaluates their outcome. A mismatch or missing observation prevents quality acknowledgement and preservation. Current preservation also requires the matching durable operation and outbox record. The durable acknowledgement retains the full reviewed lines, and the restore check requires those lines to match the retained command exactly. Earlier receipts without acknowledged lines remain readable under current authority and cannot establish preservation.

`GET /internal/v1/quality/jobs/{job_id}/context` returns the binding, current quality revision and first bounded page of required lines. It is available before the first quality record.

The reviewed `quality-preservation.v1` probe is `SELECT * FROM public.quality_preservation_v1($1::text[], $2::jsonb)`. Execute it on the connection yielded by `service_app.restore:quality_sql_snapshot` with the original operation references and the Orders bindings yielded by that context. The probe verifies the retained satisfactory acknowledgement, current work and the matching Orders custody receipt and authority. A passing row requires all three checks. The one-argument form reports local receipt and work evidence and leaves `passed` and `custody_preserved` false.

The service stores a digest of the complete acknowledgement in the transaction that records it. The probe compares the restored receipt with that digest. Receipts recorded before digest capture remain available through operation lookup and cannot supply preservation evidence.

The restore caller supplies dedicated Service Operations and Orders connections from the same database set. The snapshot context verifies the latest Orders custody receipt, payment and commitment, and the current authority returned by `public.service_quality_authority_v1(uuid, uuid, uuid)` for the job, actor and organization. It supplies the verified bindings only to the read-only Service Operations session used for the probe. The same read applies to the source and restored sets. Require one passing row per requested operation.

Pending writes recheck the verified review authority deadline after taking the job and operation locks. Expired authority cannot reserve an operation or reopen an acknowledged operation's follow-up.

Record submission authenticates the reviewer before consuming the body. Each service process accepts one submission at a time with an 832 MiB JSON request budget and a ten-second body deadline. The budget includes up to 1,000 lines with 30 tests and three other checks per line, including JSON-escaped findings. A busy service returns a retryable response before reading the body.

Pending operation lookup requires the currently assigned independent reviewer. A downstream outage still permits lookup when the reviewer assignment can be verified.

When a retry opens a follow-up for an acknowledged operation, lookup returns the unresolved follow-up after checking the reviewer assignment. Successful recovery resolves the follow-up and returns the original acknowledgement.

The private terminal acknowledgement includes the exact recorded lines and findings from the retained command. Successful submission, identical replay and authorized operation lookup with no unresolved follow-up return the same acknowledgement.

A verified satisfactory acknowledgement retains the custody receipt identifier and revision. The restore read requires both to match the persisted source verification.

After rework, every failed line that remains in the current scope requires a newer acknowledged progress observation. Waiting updates do not satisfy this requirement.

Quality commands return HTTP 403 for a reviewer without current independent review permission. A permitted reviewer submitting a stale binding receives HTTP 409 with the `stale_revision` code.

If the full job authority read times out, an independent current review assignment can authorize a durable pending operation under the original reference. Lookup can recover the same follow-up while job authority is unavailable. Retry the original command to complete it once job authority and all downstream checks recover.

Terminal operation lookup checks current independent reviewer permission for the original job, watch and business. Later work revisions and incident pauses leave the retained acknowledgement recoverable under the original operation reference. Current-record reads still require live work, payment and custody checks.

For paid repair jobs, acknowledgement locks the accepted scope, diagnosis and received intake and rechecks them against the current quote before writing. Current reads and the reviewed restore read verify the same local bindings in their Service Operations snapshot. An intake revision, superseded diagnosis or changed acceptance withholds current preservation even when the authorized work revision and Orders projection are unchanged. Historical acknowledgement lookup remains available under current reviewer permission.

The restore read resolves the acknowledged custody reference from the same Orders intake facts as the published custody receipt read. It requires the latest intake for the order and matches the receipt revision and received time against the retained quality binding and the current signed custody projection. Live and restored reviewer independence checks include recorded performers for the same business, job and watch across assignment and scope revisions.

Pending submission and private operation recovery also check retained progress for the reviewer on the same job, watch and business across assignment and scope revisions. Current and restored preservation require the latest progress for each reviewed line to retain an outbox payload with the exact operation, job, revision and recorded state.
