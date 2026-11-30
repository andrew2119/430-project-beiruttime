# Eligibility v1

The eligibility image runs its service-local `package_contracts.py` entrypoint.
It adds the decisions declaration to a temporary registration tree and invokes
the published contract packager, providing `bt_contracts.eligibility.decisions`
before service imports. Shared registrations remain intact.

Private commands: `POST /v1/eligibility-decisions`; durable lookup: `GET /v1/eligibility-decisions/operations/{operation_id}`. Reads and retries require current identity, business and case permission. Operation identifiers are scoped to their actor and consent. Reusing one with different bytes conflicts. A receipt reports historical outcome, never current permission to execute.

`v1.py` is the strict schema. The current-context provider must authenticate the consumer, authorize the exact actor/case/business, bind current request, watch commitment, accepted retained quote, consent, independent assignment and objective synthetic source facts. It supplies authoritative UTC time and a permission expiry independent of retained price expiry. No payment or wealth predicate participates. Missing, malformed, denied or timed-out providers cannot create a grant. Calls have a 1.2-second bound. The runtime composition steward must supply `eligibility_current(consent_id, actor_id, authorization)` returning this exact schema. The service runtime installs the bounded provider and shares the command transaction for current reads.

Reviews preserve correction and verdict history separately. Reason is a short decision explanation, never raw private evidence. Only the assigned independent reviewer may review; buyer and same-case brand approver cannot. Prepare and consume require their respective scoped permissions and current matching review. Approval and execution consume distinct single-use grants. Current identity, organization, assignment, policy, consent, request, watch, quote and review must still match. At expiry equality a grant is ineffective. Quote retention does not extend permission.

The local consent row is the serialization fence for withdrawal, review and grant commands. Withdrawal makes all grants ineffective immediately. Both request and order acknowledgement receipts are required for final withdrawal. Producers must serialize material invalidation and authority revocation with consumption before connected acceptance; a cached context is insufficient. Runtime registration, provider serialization and connected database/restart proofs remain required.

New consumption commands return unavailable (503) until a producer-backed fence
serializes request, quote, business and identity authority changes with consumption.
Separate live reads and their permission expiry do not provide that fence. No state,
receipt or event is written for unavailable consumption, so the same operation
identifier remains retryable. Existing receipts remain historical outcomes only.

Responses use `eligibility-result.v1`, operation/subject/watch/actor/organization identifiers, expected revision, current revision, state, pending reason, next actor and next review time. A missing current provider returns an unavailable 503 without case identifiers or a receipt. Pending is retryable with the same operation identifier and does not create a terminal receipt. Denied/stale results are terminal receipts; a corrected action needs a new identifier. Public summaries contain only state, reason code and bound revisions, never source facts, evidence references or review explanation.

Runtime source requirements: the version-bound internal customization request read
must additionally return watch_id (UUID), identity_current, commitment_current, source_facts_current
and synthetic_identity_pass (strict booleans). These are current authoritative
facts, never inferred from a submitted request or from evidence existence. Missing
fields leave the command unavailable. Pricing uses its published v3 validation:
brand kind, USD, valid status, committed economics, acceptance instant, no preview
deadline and the exact buyer, business, request and quote revisions.

`PUT /v1/eligibility-decisions/{consent_id}/assignment` requires the platform
eligibility.identity.assign permission and expected_revision (zero initially),
reviewer_id, brand_approver_id and quote_id. Only an active consent can be assigned.
The reviewer must differ from buyer and brand approver. Reassignment advances the
assignment revision, invalidating earlier review bindings. The selected quote and
business authority are checked live before any decision or private evidence read.

The runtime current provider exposes `consumption(tx, command, actor_id,
authorization)` as an asynchronous context. It requires the composition's
`eligibility_authority.fence(command, actor_id, authorization)` context to lock
all authoritative request, watch, accepted quote, business and identity authority
producers against invalidation. That context must acquire in a consistent order,
release on cancellation, and retain authority through the local transaction's
commit or rollback; an expiring token or separate HTTP reads are insufficient.
Current facts and current command permission are read again inside the fence.
Only then does the ordinary exact-grant transition write state, operation receipt
and event atomically. Historical receipt retries do not consume again or require
a new fence. Missing authority or failed bounded acquisition returns 503 without
writing an operation receipt. Producer composition and connected race proof are
deferred until that implementation is supplied; the runtime has no permissive
fallback.
