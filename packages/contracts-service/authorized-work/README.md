# Authorized work v1

Private commands and operation lookups use the same actor, organization, job and watch partition. No public projection, event or preview includes notes, readings or part references. No file upload is accepted here; restricted evidence stays with its permission-scoped producer.

The immutable command binds current source, retained quote and policy revisions. Orders must validate current identity, business capability, assignment, accepted lines, canonical watch commitment, custody and held payment on every read and write. A declined quote permits only controlled unrepaired return. Historic retained economics confer no execution permission. All active money remains retained integer USD cents in Orders; this module never charges or owns balances.

`POST /internal/v1/authorized-work/commands` and `GET /internal/v1/authorized-work/operations/{operation_id}` are the additive composition boundary. Responses contain schema_version, operation_id, subject_id, watch_id, actor_id, organization_id, expected_revision, state, revision, pending_reason, next_actor and next_review_at. States are recorded, pending and paused. Denied and stale are typed errors. A duplicate with different bytes conflicts. Unknown results retry the exact operation. Authentication and bounded provider adapters must be supplied by runtime composition before these operations are exposed.

The provider implements `authorize(command, actor_id, organization_id, now)` and `hold(command)`. Calls have a two-second deadline. A hold response must bind operation/job/watch/source revision and durably block work, handover and payout while invalidating old quality. The operation intent and pending pause survive restart before any remote hold request. Reconciliation resends the same operation; conflicting receipts remain pending. Missing provider, timeout or malformed authority never confirms work. Current authority is rechecked even on duplicate and lookup.

Observations use UTC instants, never civil appointment inputs. Required lines must all have actual progress before local completeness is true; completeness is never quality, receipt or release permission. An incident retains previous observations and original condition at the custody producer. No local resume command removes a pause. Renewal and incident resolution belong to current Orders authorization and a subsequent versioned composition.

Connected prerequisites C14, S02, O05 and O06 remain deferred. Local fixtures prove only this boundary. Re-run denied, stale, lost-response, duplicate and restart cases with actual providers before connected acceptance.


`context(subject, actor, organization, now)` is the provider's current assigned private-read check, independent of historic work execution permission. It returns Authority for that exact scope and a verified responsible_actor_id. `authorize` additionally validates execution and the responsible next actor. A scoped historic lookup does not demand that its old quote is still current. Local pre-write stale/deadline rejections retain immutable rejection receipts; only these return not_applied, allowing a reviewed fresh command. An uncertain receipt never clears the reference. Conflicting durable hold revisions remain pending for reconciliation.

The local persistence adapter uses a supplied private database file and its additive L19 migration. It is not registered in the shared runtime. The runtime steward must supply database placement, authenticated bounded producers, current read/command permission adapters, durable reconciliation scheduling and the journal-backed hold operation before exposure. Escalation is due 48 hours after a held observation without progress; the responsible next review is bounded to 24 hours. No claim of automatic escalation delivery is made by this module.

The feature declares `/business/work` in its local delivery contract and uses the shared page composition. Shared shell and private read-scope adoption remain deferred to their owner. No second scope provider is mounted here. The reads are `authorized-work.v1` keyed by current access fingerprint and subject, and `authorized-work-history.v1` with the same partition plus offset. Both use open-only warming and zero freshness; retained answers are suppressed on confirmed access denial. First-frame, arrival, measured size and connected navigation proof remain deferred until shared composition is available.

Retained hold intents reconcile through the identical command reference and immutable body after a current assigned private custody check for actor, organization, job and watch. Changed current quote, policy or source revisions do not rewrite or strand the original hold bindings. New observations still require current revision authorization. Denied access and a changed watch block reconciliation.

A wrong responsible-person reference is a definitive `responsible_actor` rejection. Its immutable rejection receipt survives restart and returns `not_applied:true`; correction uses a new operation reference. Existing uncertain operations retain their original reference and body.

Loss and damage use the current assigned private custody check through `context`, including pending payment and declined unpaid jobs awaiting controlled return. They retain exact scope/revision bindings and responsible-person checks, but do not require execution permission or held payment. Missing current custody, expired permission or denied scope cannot record an incident. Progress and material changes continue to require current execution authorization and confirmed held payment.

Progress rejected because the job is paused receives a durable immutable rejection receipt with `not_applied:true`. The draft may then be corrected under a new operation reference, including reporting another incident; the paused job remains paused. Uncertain operations keep their original reference.

New observation preparation obtains a fresh scoped server response for the observation instant and one-hour next review. Before and after readings carry separately entered UTC instants, checked against that response and again against command admission time. Preparation failure sends no command. The prepared command retains all instants and its operation reference unchanged across retries and language changes.

The registered service module mounts bounded command, operation, context, observation and current-observation routes under `/internal/v1/authorized-work`. Runtime persistence uses PostgreSQL; local storage remains available for isolated contract tests. Commands and acknowledgements carry scope and assignment revisions alongside source, quote and policy revisions. Current observations count only progress matching every current binding; the response never authorizes release.

The published Orders paid-scope command establishes a job. Service Operations obtains the current assignment and bound custody reference, then verifies the published Orders commitment, paid order fact, financial readiness and custody receipt alongside active business capability. The signed assignment supplies the restricted custody projection needed by job staff. Incident delivery uses the same immutable operation reference and requires the exact bound `HoldReceipt`. An unavailable hold receipt keeps the locally retained incident paused.

Current observations include the durable local `paused` flag. A paused job exports `state: paused` and `complete: false` even if earlier progress covers every required line and the upstream job still reports authorization. Incident retries retain the original operation and never clear this pause merely because delivery failed.

The mounted context returns a durable preparation reference in `expected_revision`. It binds the actor, job, business, local work revision, accepted scope revision and assignment revision. The command echoes that value unchanged. An older client that omits scope and assignment revisions can use this reference. Explicit revisions must agree with the prepared reference. Older commands carrying a raw work revision retain their existing revision checks.

Progress accepts bounded `observations` per recorded line. Each item carries keyed test findings, actual fit and returned-parts findings. Only the latest acknowledged progress for each line under the complete current job binding can support quality. The current work response returns the observation digests and source revision. The separate private history retains the actual observations, parts and timing readings.

For a progress form that records one line, send `observations: [{line_id, tests, fit, returned_parts}]` alongside `line_ids: [line_id]`. Collect one actual result per applicable test using the exact key expected by quality, plus the actual fit and returned-parts findings. The test map accepts 1–30 entries with keys of up to 120 characters. Each finding accepts up to 2,000 characters and starts with a non-whitespace character. Keep the serialized findings with the prepared operation so a retry sends the same body and operation ID. The acknowledgement's `missing_observation_line_ids` identifies recorded lines that still need findings.

The current observation response reports completion only when every required line has retained actual findings and its matching outbox entry. Progress with missing findings remains visible in private history. An assigned worker can submit the actual findings in a new progress operation against the current work revision.

Historical operation lookup requires the original actor and business plus current assigned private read access for the retained job and watch. An acknowledged operation remains recoverable after payment or commitment changes. Conflicting hold evidence is retained separately for reconciliation. The original acknowledgement remains recoverable and the job stays paused.


Progress submission requires a current performer assignment for the authenticated actor. Quality reads a local snapshot of recorded observations under its own independent reviewer assignment. An Orders hold acknowledgement timestamps the retained incident outbox entry. A conflicting revision is recorded under the same operation reference in the private hold conflict table. The original Orders receipt and outbox acknowledgement remain intact.

To complete a line whose earlier progress omitted quality findings, submit a new progress command to `POST /internal/v1/authorized-work/commands`. Prepare against the current work context and use a new operation ID. Include the line in `line_ids` and its actual keyed test, fit and returned-parts findings in `observations`. Recover an uncertain submission using the original operation ID.

Every new command rechecks the authority deadline after acquiring write locks. An expired incident command cannot record a pause or send an Orders hold.

New progress acknowledgements include `missing_observation_line_ids` for the submitted lines that still need findings. Recovering the operation returns the same list. An empty list describes that submission only. The current work read returns `missing_observation_line_ids` for the full required scope, including lines with no progress yet. It also checks current authorization, held payment and pause state before reporting completion.

The mounted command accepts a single authenticated JSON submission of up to 80 MiB, including all findings for one line or the full command scope. Each service process admits one command at a time and allows ten seconds to receive its body. Retry a busy response with the original operation ID.

Private observation history returns up to 50 complete operations per page within a 40 MiB budget for stored command bodies. Continue with the returned `next_offset`, which advances by the number of operations returned. A single valid command fits in the budget.

The paid-job acknowledgement retains the original assignee. Progress uses the signed current performer assignment and its revision, so an authorized replacement can record work without changing the original job acknowledgement.

Private history checks current assigned record access for the retained job and watch. Assigned readers can recover observations during payment or commitment interruptions. Current completion is reported by the current-observation route.

The work context exposes accepted lines for progress after verifying the current performer assignment, held payment, accepted quote and retained paid-job acknowledgement. When those checks are unavailable, current assignment, custody and business capability can still support loss or damage reporting. The same context then returns `state: incident_only`, an empty `accepted_lines` list and the preparation reference needed to report the incident.

Each accepted line includes `quality_observation_required` from the current authorized scope. For a required line, the progress form can collect keyed test results, the fit finding and the returned-parts finding and send them together in one `observations` entry for that line. Existing progress notes and timing readings can still be saved on their own. The acknowledgement identifies submitted lines that still need findings.
