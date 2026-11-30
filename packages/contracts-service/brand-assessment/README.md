# Assessment v1

Commands: POST /v1/brand-assessments/{subject_id}/commands. Private read:
GET /v1/brand-assessments/{subject_id}. Operation lookup:
GET /v1/brand-assessments/{subject_id}/operations/{operation_id}.

The server resolves current identity, selected official business, technical scope,
qualified membership, capability, immutable five-option request, watch and assignment.
The caller cannot supply these facts as authority. All provider calls have a bounded
timeout. Missing authority is unavailable; mismatched authority is denied.

Every command binds the fields in v1.py. A duplicate operation with different bytes
conflicts. Identical retries return the retained result after current read authority
is checked. Stale request, assignment, capability or record revisions deny new writes.
Correction blocks assessment immediately, retains the old scope and reason, and sends
one durable Catalog revision request with the same operation reference. A timeout
remains pending; lookup or retry uses the same reference. Only Catalog's matching
receipt completes correction. A correction never grants execution permission.

Results include schema_version, operation_id, subject_id, watch_id, actor_id,
organization_id, expected_revision, state, revision, pending_reason, next_actor and
next_review_at. Assessment history retains source and assignment revisions.
No evidence bytes, private references, quote economics or execution permission are
published. UTC timestamps come from the server. This module schedules no appointments
and collects no money. Local fixtures are synthetic and confer no permission.

## Provider and delivery boundary

The current resolver returns active, technical, official_brand, actor_id,
organization_id, subject_id, brand_id, watch_id, request_revision, capability_revision,
request_state, base_id, caliber_id, option_snapshots, approver_id and quality_reviewer_id. It must resolve
these from current private source records with a bounded dependency call. The source
request must be submitted and contain exactly the five named dimensions. Qualification
must cover the actual base, caliber and requested interventions, not a staff title.
The resolver must fail closed during revocation or source uncertainty.

The Catalog adapter accepts catalog.request-correction.v1 with the original operation,
request, watch, brand, assessor, assignment and source revision plus reason. It returns
revised only after preserving the prior immutable five-option scope and reason and
invalidating affected execution permission. Its receipt binds operation_id, brand_id,
watch_id, request_id, previous_revision and request_revision. Lost responses reuse the
same operation. delivery.py admits one 1.2-second attempt per invocation; the runtime
must provide authenticated Catalog transport and bounded scheduling. The local store
commits correction state, history, operation receipt and delivery intent together.

Runtime composition, current provider implementations and distributed serialization
remain integration boundaries. The local durable store is a contract implementation,
not proof of connected provider behavior. It must not be used as authority for money,
consent, approval, custody or execution.

## Page delivery

The private read key is brand-assessment.v1 plus request reference, partitioned by
the existing root access scope. The shared read is open-only and immediately stale:
no private request is warmed on public navigation intent. The existing provider keeps
answers only within that access partition and draws content during refresh. Loading
uses the shared first-load skeleton; no additional provider, shell or arrival effect
is mounted. The shell owns ready-before-press navigation and shared arrival behavior.
No per-page size measurement or newer warming improvement is asserted by this module.
The page edits one explicitly selected request; it does not present a truncated queue
or invent a server total. Pending commands remain in memory with one exact reference;
language changes neither remount the form nor send a command.

Current reads preserve historic request/capability bindings and expose separate
current_request_revision, current_capability_revision and current_scope. Scope changes
redact the historic assessment and require a fresh claim. Every fresh assessment gets
an immutable identity and revision for downstream binding. Reassignment, release and
correction clear current assessment identity without deleting history. Unassigned
reads contain only a claimable summary and the current request scope; old private
receipt reads require the current claimant.

Delivery attempts are capped at five, spaced by increasing 30-second intervals.
The final reservation durably retains the follow-up assignment before transport begins,
so a process restart cannot strand an exhausted correction without ownership.
Only a matching durable provider receipt completes correction. Operator retry
admission and runtime scheduling remain the composition owner's responsibility.

## Current composition limitation

No public route entry is shipped while shared-shell registration is absent. The
bilingual authenticated view mounts the functional form for the composition owner;
it must only mount inside the existing shared read scope. The page-contract register
accepts internal routes only and is outside this module's ownership. Registration,
the public route entry, page size measurement and connected rendering remain deferred. No second provider is
created here.

The current read includes assessment_id, assessment_revision, assessor_id, feasibility,
parts, limitations and lead_time_basis. Persisted findings render separately from
unsaved edits. A record-level denial conceals findings and clears command inputs and
the pending command from memory. Part item lengths are constrained on every command.

Composition supplies assign_followup(organization_id, subject_id, operation_id), a
bounded current assignment lookup returning a qualified responsible person's reference.
It must return the same assignment for an identical operation and fail closed during
uncertainty. Correction retains responsible_operator_id, next_action, next_review_at
at 24 hours and escalation_at at 48 hours. Missing assignment rejects correction admission as unavailable. Runtime must deliver first-response and escalation work against
these retained deadlines and record progress; those connected operations remain owed.
The local deadline record does not claim an escalation message was delivered.

Watch identity changes also conceal historic findings and require a fresh qualified
claim. Reads expose current_watch_id separately from the retained watch binding.
A retained pending correction exposes its original operation reference and recovers
through the private operation lookup, without reconstructing a command after remount.
Correction admission requires a qualified responsible person from assign_followup;
a missing or invalid assignment returns unavailable and rolls back all local changes.
The follow-up provider must verify current qualification before returning a reference.

The registered PostgreSQL module mounts claim, command, read and operation routes, plus the authenticated producer `GET /internal/v1/brand-assessments/{assessment_id}/current` for Pricing and Catalog. The assessment form retains the full parts, limitations and lead-time findings. Quote scope requires assessor-supplied assessed lines and a technical summary. A feasible decision submitted without both scope fields retains its assessment acknowledgement and reports `quote_ready: false`. Earlier acknowledgements with generated scope stay recoverable and are ineligible for quote export. Private parts notes, limitations and lead-time basis stay in the private record. A submission with only one scope field returns 422 with code `assessment_scope_required` and leaves the claim revision and operation history unchanged. The current response supplies `id`, `revision`, `request_id`, `request_revision`, watch, business, buyer, assignment and capability bindings, `status: feasible`, `current: true`, USD, assessed lines and exact line identifiers.

The authenticated Catalog read `GET /internal/v2/customization-requests/{request_id}` must supply the current request, brand, buyer, configuration and option revisions. Independent qualification supplied through `assessment_qualification` binds the canonical watch identifier and revision to the same request revision. Any watch fields supplied by Catalog must agree with that binding. The separate `assessment_followup` dependency supplies current responsible-operator authority for correction. Unavailable qualification withholds claim and export, and unavailable follow-up withholds correction.

PostgreSQL correction recovery uses `POST /v1/brand-assessments/{subject_id}/operations/{operation_id}/recovery` with current business write permission and the original claimant. Each invocation reserves at most one of five delivery attempts before sending. The delay after each reservation increases by 30 seconds. The final reservation puts the retained responsible operator in charge of follow-up. Delivery uses the published `POST /v2/customization-requests/{request_id}/corrections?organization_id={brand_id}` with the retained revision and five option selections, original idempotency key, signed service provenance and current human authority. Completion binds the durable acknowledgement to the original operation through the authenticated correction exchange and checks the canonical watch against current qualification for the next request revision. The acknowledgement must also match the request, buyer, brand and configuration. The original local operation acknowledgement is immutable. The current assessment record reports recovery progress.

Correction submission attempts delivery after committing the local operation. Operation lookup can retry a due delivery and reports the retained correction's progress. Submission, lookup and explicit recovery share the same retry schedule and attempt limit.

`authority.py` defines the authenticated authority operations and strict response shapes. The local claim revision and the source assignment revision are retained separately. Current assessment uses one authority snapshot for verification and output, including the current option set. Previously retained assessments without a source assignment binding require renewed assessment.

Operation lookup projects a redacted `revised` summary when the current claimant's source bindings have changed. The original acknowledgement remains immutable in storage.

The private current assessment exposes `quote_ready`. A feasible record needs assessed lines and a technical summary to become quote-ready. Earlier records without scope require a new assessment operation. The current route publishes the complete assessed scope, including optional lines, and preserves each line’s `mandatory` flag for quote validation. The claimant can submit revised findings with a new assessment operation against the current record revision.

New command acknowledgements retain `quote_ready` as of submission. For a feasible assessment, the form submits the assessor's `technical_summary` and `lines` in the same command and uses the acknowledgement to distinguish saved findings from a quote-ready assessment. Each assessed line has a stable UUID, label, kind and mandatory flag. Use the private current read to check live readiness after recovering a historic acknowledgement.

When the source assignment advances, the newly qualified assignee can read the record and claim revisions needed to replace the stale claim. The reassignment view withholds the previous claimant's findings and receipts. A pending correction retains its existing recovery process.

Correction operation IDs must use ASCII letters, digits, underscores, hyphens, colons or periods. An invalid ID is rejected before the correction or its delivery is recorded.

An assessor can complete an earlier feasible assessment through `POST /v1/brand-assessments/{subject_id}/commands`. Read the current claim, send a new `assess` operation with its revisions, and submit the feasible decision with its technical basis. Supply the assessed lines and technical summary together to make the assessment eligible for a quote. Use the assessment ID from the new acknowledgement for the quote. Retry an uncertain submission with the original operation ID.

The internal current producer exposes only assessed scope, identifiers, revisions and approval authority needed by the consuming services. The claimant reads private findings and recovery through the scoped assessment routes.

The current claimant can reassign to an independently qualified replacement. The signed eligibility read checks the replacement and binds the current source assignee and assignment revision. The handoff advances the local claim and operation revisions in one transaction. The replacement can continue under that local claim while the source assignment remains current. The original claimant can recover the handoff acknowledgement under the original operation reference. Writes recheck the authority deadline after replacement eligibility or correction follow-up is resolved.

Pricing's quote path requires the authenticated Catalog current request DTO to include
`watch_id` as a canonical UUID string for the requested revision. It compares that
field with the current assessment's `watch_id`. Both values must resolve to the
same canonical watch bound by current qualification. The request's free-text
`watch_reference` is private and carries no authority for this comparison. Connected
quote proof depends on Catalog publishing this binding.
