# Current Orders producer composition

The process mounts typed job allocation, job authorization, custody, refund and release commands. Every current-source port runs inside the caller's bounded Orders transaction. Missing ports fail closed. Implementations must use authenticated current source contracts and serialize the final permission, assignment and source revisions; a cached response cannot grant authority.

Start Orders with `service_app.main:create_app`. This entry point installs the
current sources, release guards and private simulated callback capture setting
alongside the Orders routes.

The normal Orders process reads the locked order, accepted quote, watch and
custody record directly. Current custody, custody history and confirmed operation
evidence require current custody authorization. If that authority is unavailable,
the reads return 503. Command
execution and replay require current handoff and action permission. Money policy uses the
accepted quote for economics and the Orders dispute record for local hold
enforcement.

Orders hosts install the typed source ports listed below, or supply a complete
composition through the factory. A producer that implements the fenced HTTP
contract can instead publish its path through the corresponding
`BT_<DESTINATION>_ORDERS_AUTHORITY_PATH` setting. Orders sends that request
with a service credential for the configured owner and uses the registered
origin or its `BT_<DESTINATION>_URL` setting. No authority endpoint is
assumed. A port without an installed provider is unavailable.

| Source override | Producer | Methods |
| --- | --- | --- |
| `BT_ORDERS_CATALOG_SOURCE_PORTS` | Catalog | `authorize_orders_allocation_grant`, `allocation_decision` (recovery), `job_scope`, `job_recovery_scope`, `job_operator_recovery_scope`, `authorize_orders_execution_grant` |
| `BT_ORDERS_SERVICE_OPERATIONS_SOURCE_PORTS` | Service Operations | `authorize_orders_allocation_grant`, `allocation_decision` (recovery), `job_scope`, `job_recovery_scope`, `job_operator_recovery_scope`, `money_policy` |
| `BT_ORDERS_CUSTODY_SOURCE_PORTS` | Trust for sales, Service Operations for jobs | `custody_current` |
| `BT_ORDERS_REFUND_SOURCE_PORTS` | Trust | `refund_authority`, `refund_basis` |
| `BT_ORDERS_RELEASE_SOURCE_PORTS` | Trust for sales, Service Operations for jobs | `release_current`, `release_recovery` |
| `BT_ORDERS_PAYOUT_RECIPIENTS_SOURCE_PORTS` | Private payout recipient boundary | `payout_recipient_current`, `bind_transfer` |
| `BT_ORDERS_TRUST_SOURCE_PORTS` | Trust | `money_policy`, `dispute_hold_authority` for reviewed decisions |
| `BT_ORDERS_OPERATION_PROVENANCE_SOURCE_PORTS` | Orders records | Optional additional `verify_operation_provenance` |

The request carries `schema_version` (1), the method name, the exact named
`binding` validated by the producer, and `hold_until` in UTC. A successful
response contains exactly `binding_hash` (SHA-256 of the raw request bytes),
`held_until`, and the typed `result`. The responding owner takes its own
current permission and revision fences before replying and keeps them through
`held_until`, including on a lost response. Orders sets a local database
transaction timeout and asks the source to hold one second beyond the cutoff.
Deployment clocks must stay within that margin. The source may refuse a
deadline it cannot honor. HTTP 403 denies access. An unavailable endpoint,
malformed result, different digest or shorter fence makes the action
unavailable. Source modules receive the active Orders transaction as their
first argument and must uphold the same transaction-bound guarantees.

The two remote grant authorization methods only attest current authority.
`authorize_orders_allocation_grant` validates the exact allocation binding and
returns `CurrentJobDecision`. `authorize_orders_execution_grant` validates
the exact command, scope revision and retained allocation and returns a strict
boolean. An affirmative reply requires the grant to be exclusively redeemable
by Orders for that purpose. The owner must deny a grant used elsewhere or
assigned to a different purpose and fence revocation and scope changes until
the requested deadline. These calls leave the grant unchanged at the source
even if the reply is lost. The recovery form of `allocation_decision` only
checks current access to the original operation. It remains usable after
redemption. The transaction-local module ports may still redeem using the same
Orders transaction.

Orders records the grant ID once across both purposes. It commits allocation
redemption with the order, operation receipt and payment notice, or execution
redemption with the job, receipt and outbox event. A rollback leaves the grant
available for the same operation to retry. The outbox delivers
`orders.payment-action-required.v3` with the exact order, buyer and order
revision. Sample notices use `/internal/v3/payment-events`. Other notices
use `/internal/v1/inbox/events` with the retained sample classification.
The payment clock starts when
Orders accepts the matching durable delivery receipt at
`/internal/v3/payment-notices`. Existing successful bindings are carried
forward into the redemption registry.

Refund recipient identity, buyer and route come from the exact confirmed
payment attempt in the sole journal. Release preview and new reservations
resolve the accepted payee through the private payout recipient boundary.
The transaction-bound `payout_recipient_current(tx, context, order_id, subject_id)`
port adapts that boundary's current verified version. It returns
`VerifiedPayoutRecipient` with the stable recipient ID, current recipient version
as `revision`, method as `route`, and exact opaque reference. A scoped read
with no verified version returns null. A denied or unavailable read uses the
same errors as the other authority ports. The producer checks current permission,
order and payee scope and fences the exact recipient selection through Orders
commit. The transport binds `context`, `order_id` and `subject_id` and dispatches
through the configured private payout recipient boundary.

The selling organization is the payee for business orders and the seller is the
payee for private orders. Orders verifies that scope under the order lock.
For a nonzero payout, the journal requires an acknowledgement from
`bind_transfer(tx, context, order_id, transfer)` before committing a new
reservation. Its fenced request binds `context`, `order_id` and `transfer`.
The transfer is an Orders journal `PayoutTransferBinding` with the original
operation ID as `transfer_id` and the exact verified recipient version. The
private boundary checks current authority, retains the immutable binding once
for the transfer and returns the matching acknowledgement. Repeating the
same binding returns the original; a conflicting binding must be denied.
The sole journal retains the exact destination with the movement and checks
the same binding before a pending transfer can settle. Recovery uses that
destination even after the payee selects a newer version.
It still checks current release access, responsibility, holds and settlement
conditions.

Trust opens a hold via its authenticated, durable intent at
`POST /internal/v1/dispute-holds`. Orders checks the intent digest, local
participant and exact actual receipt, and serializes acknowledgement with
payout settlement. Reviewed financial decisions still require current Trust
assignment authority.

An Orders host can also supply the complete composition through
`BT_ORDERS_CURRENT_SOURCES_FACTORY` using a `module:factory` reference.
Local tests supply source implementations through the same contracts.

Connected use requires producer-side fences for accepted job scope and grant
consumption, current custody and return approval, refund basis, and release
inspection or quality and dispute hold. The source owners must supply these serialized bindings before connected
acknowledgement. In particular:

- Catalog, Eligibility and Service Operations must supply accepted scope and
  assignment with current approval, consent and grant consumption for
  customization, and S02 accepted scope with current assignment for repair.
- Custody needs the scoped record and signed handoff authority, including
  inspection, business assurance or independent job quality as applicable,
  and any approved return binding.
- Refunds need an authorized basis, exact limit and current buyer destination.
  Releases need the current recipient and the T02 hold fence through journal
  commit. Orders pairs that hold authority with its own release receipts and
  balances.

- `job_allocation_authority.decision(tx, binding, recovery=...)` returns the published `CurrentJobDecision`. The typed command is `POST /internal/v3/job-allocations`. Both job journeys recover the original receipt at `GET /internal/v3/job-allocations/operations/{operation_key}` with the selected organization.
- `brand_job_current_reader(tx, command, order)` returns the published job `Scope` after checking current access. For customization it also provides `consume(tx, command, scope, allocation)`, returning exactly `True` only after consumption of the exact current execution grant within the transaction. `recovery_scope(tx, command, order, allocation)` checks current access and the retained allocation for an already committed job. It can resolve that binding after the grant is consumed. Orders binds the existing allocation, retained quote and current paid funds, then persists one job, immutable operation and outbox event. Repair uses the accepted service binding. Pending recovery retains the existing Orders responsible operator and its opening time. If the current job scope times out, Orders rechecks access through the independent recovery scope before recording pending reconciliation. If that access check is unavailable, the request returns unavailable. Creating or reading a recovery record requires current record access. The pending receipt carries the original operation, responsible actor, next action and review time. Lookup and resubmission require current source authority.
- `custody_current_reader(tx, context, order_id)` returns custody `Facts` after current record permission. It must bind current custody, watch, recipients, accepted address and condition, inspection or assurance, quality and approved proof. The PostgreSQL repository serializes on the canonical order; its immutable operation and private outbox commit together. Buyer receipt requires `Facts.accepted_window_hours` from the retained acceptance and binds the complete deadline immutably; technical intake does not.
- `refund_current_provider.authority(tx, command)` and `.facts(tx, command)` return the published refund authority and basis facts. `.movement(tx, plan)` returns `(Movement, money_policy_reader, producer)`, using the original confirmed payment and retained buyer destination. Orders derives refundable principal and outstanding refunds from its own retained quote and sole journal. The two-second facade uses database time and reserves through the existing money transaction. Lookup rechecks current permission before returning the original operation.
- `release_current_provider.current(tx, context, order_id)` returns a current release `Snapshot`. `.movement(tx, command, snapshot)` returns `(Movement, money_policy_reader, producer)`. Orders verifies retained economics, actual payment, actual buyer custody receipt, refund totals and exact destination before reserving through the sole journal. The journal composes payments from its signed original payment and retained quote. A custom provider also supplies `.bind_transfer(tx, context, movement)` for nonzero payouts. It returns after verifying the private boundary acknowledgement for the exact movement or raises on denial or unavailability.
  A provider can supply `recipient(tx, command, original_attempt_id)` for refunds
  or `recipient(tx, command, snapshot)` for release, returning a current
  `SavedSimulatedRecipient`. Orders then builds the movement itself and uses the
  configured serialized money-policy reader. The reader owns current hold, inspection, assurance, quality and responsibility. Orders verifies the simulated destination and its retained payee. Recovery reads the original transfer and records an investigation when a hold races a reservation. Signed settlement rechecks the current hold under the same Orders transaction and records one reconciliation when blocked. Recovery rechecks current authority and uses the original signed confirmation from the journal when the hold clears. The resolution and original posting commit together, preserving the historical callback acknowledgment. An unrelated payment review or a conflicting signed outcome still blocks recovery. A signed decline received during review is retained with its exact sequence and bytes for reconciliation. The responsible operator can retire the original reservation during an acknowledged dispute hold when the decline is conclusive. The hold continues to block payout. A reviewed refund can retry at its original payment revision when that exact decline was the sole revision change. The refund still requires current authority and settles through the sole journal.

`GET /v3/orders/{order_id}/operation-evidence` accepts one to one hundred distinct `operation_id` query values and an exact `expected_revision` equal to the order revision plus financial revision. An optional `expected_custody_revision` checks the current custody record independently. It returns private, uncached, versioned `receipts`, `journal` and `custody` arrays only for actors with both journal and current custody access, and only for confirmed actual USD operations with one balanced journal posting and actual custody. The movement receipt identity and its immutable receipt revision are separate from the current custody revision. Releases use the movement source. Refunds retain an existing receipt separately from the approved refund basis. The journal command records the actual receipt and its revision at the original reservation, including when the current custody record retains that receipt during a hold. The selected operation must already bind an actual receipt to qualify for this evidence response. Pre-dispatch refunds without handover remain recoverable through their original refund receipt. The scoped `GET /v3/orders/{order_id}/refund-evidence/{operation_id}` read supplies principal and journal evidence at the exact `expected_revision` without requiring custody. Current custody reference and revision appear separately from the immutable receipt. Orders verifies its immutable checkout, movement and custody origin records for the exact selection before returning connected claims. A configured provenance source can impose an additional check. Simulated payment labels remain present.

For private native payment tests only, `BT_NATIVE_CALLBACK_CAPTURE=1` retains the exact bytes and signature produced by the payment simulator in the same transaction as callback processing. `GET /internal/v1/payment-attempts/{attempt_id}/simulator-callbacks/confirmed` requires an Orders service bearer. It returns the exact signed event linked to the posted payment; a later simulator result cannot replace it. The response includes `body_base64` and `signature`. The capture routes are unavailable by default. Replay sends the decoded original bytes and signature directly to the Orders callback receiver; no gateway header change is required.

For both native job journeys, send the Orders calls listed below directly to
the suite-owned Orders listener at `http://127.0.0.1:8105`. Use the route
as written, starting at the service root. The walkthrough transport must
select this fixed origin and allow only the listed method and path pairs,
with identifiers encoded as individual path segments. Disable redirects, use
a finite request timeout, and carry the actor's bearer session, selected
organization query and original idempotency key. Keep the same operation
reference after a timeout. On authentication expiry, refresh the actor's
session through Identity before retrying. Orders checks current permissions
on commands, lookups and recovery.

| Journey step | Method and route |
| --- | --- |
| Allocate | `POST /internal/v3/job-allocations` |
| Recover allocation receipt | `GET /internal/v3/job-allocations/operations/{operation}` |
| Authorize customization | `POST /internal/v1/brand-jobs` |
| Authorize repair | `POST /internal/v1/service-jobs/paid-scope` |
| Read authorization receipt | `GET /internal/v1/brand-jobs/operations/{operation_id}` |
| Recover pending authorization | `POST /internal/v1/brand-jobs/operations/{operation_id}/recover` |
| Record intake or buyer handback | `POST /internal/v1/custody/commands` |
| Read custody | `GET /v1/custody/{order_id}` |
| Read custody receipt | `GET /internal/v1/custody/{order_id}/operations/{operation_id}` |
| Preview release | `GET /v1/releases/{order_id}` |
| Submit release | `POST /v1/releases` |
| Read release receipt | `GET /v1/releases/operations/{operation_id}` |
| Recover pending release | `POST /v1/releases/operations/{operation_id}/recover` |

For both customization and service, set `composition.allocation.command` to
`/internal/v3/job-allocations` and `composition.allocation.lookup` to
`/internal/v3/job-allocations/operations/{operation}`. The allocation contract
exports both paths. An exclusive-commitment denial is also recoverable with the
original operation key and current source permission. Denials recorded before
the binding migration become recoverable after an authorized, exact command
retry. Newly authorized jobs return the canonical `payment_operation_id`
and `payment_revision` in the immutable receipt. The `binding` retains the
submitted command for exact replay. The release movement uses `snapshot.receipt.source_id`
and `snapshot.receipt.source_revision` to reference the exact immutable
custody receipt. A post-dispatch refund that requires a controlled return
binds the current immutable return receipt before reserving principal.
An approved post-delivery return uses `Facts.approved_return` to bind the
current approval operation, revision and authorized recipient to the signed
handoff. Its receipt preserves the buyer handoff and historical deadline.

The refund reservation and its immutable dispatch intent commit together.
The refund adapter checks the approved basis against the locked Orders buyer,
watch, retained quote, order kind and seller type. It checks the retained policy
revision when present, including the immutable allocation binding for older jobs.
The local simulator reads that intent after commit and signs one deterministic
callback for the original operation. The existing journal receiver verifies
and posts it. The original operation remains pending until that commit.

Release recovery uses `release_recovery(tx, context, order_id, movement)` to
check current record access for the caller, current payout assignment, receipt prerequisites and the hold
for the exact stored transfer. The signed movement supplies its saved
destination. A confirmed outcome requires current verification of that exact
destination ID, revision and owner. A nonzero release requires a buyer handoff
with a custody producer origin record.

For both job journeys, use two distinct, stable custody operation IDs.
After job authorization, the assigned staff member records actual
`job_intake` through `POST /internal/v1/custody/commands` with the order
organization explicitly selected in the query and command. Recover the
`job_received` receipt through
`GET /internal/v1/custody/{order_id}/operations/{operation_id}` using the same
staff session and organization. This receipt establishes custody with the
job recipient before work. After independent quality approval and actual
handback, the buyer submits `buyer_receipt` under their individual session,
with the current custody revision and a second stable operation ID. Recover
that operation under the buyer's session. If a response is lost, look up
the original operation under its own scope and retry the identical command
if absent. If one handoff already has a retained command, keep its original
operation ID for that action and allocate a separate ID for the other handoff.
Before payout, the buyer reads `GET /v1/custody/{order_id}`
for the current unheld buyer receipt and its accepted deadline.

For both job payouts, use the currently assigned payout operator's session
and append `?organization_id={order_organization_id}` to all four routes.
Use the assignment for the selected order and the organization retained in
its allocation receipt. Keep the buyer session for the buyer handback.

| Step | Route |
| --- | --- |
| Preview | `GET /v1/releases/{order_id}` |
| Submit | `POST /v1/releases` |
| Lookup | `GET /v1/releases/operations/{operation_id}` |
| Recover | `POST /v1/releases/operations/{operation_id}/recover` |

The original submit body binds the same operator and organization. Retain
the original command and operation ID for replay. If lookup returns a
pending reservation, recover it under the assigned operator's session
before checking for the signed completion. If assignment changes after
reservation, the replacement operator recovers the same transfer under the
same organization.

The Orders relay claims `communications-order-timeline` independently of
catalog and inbox traffic. It sends the original event envelope to Communications
at `POST /internal/v1/events` with the Communications service audience.
Existing queued events keep their IDs and destination. The Communications
owner must register the exact Orders event types before connected
acknowledgement can be verified. A rejected event remains pending for retry.

Connected proof is deferred until the producer owners publish and install
the fenced ports above. Catalog and Eligibility must establish the exact
accepted customization and grant consumption. Service Operations must
supply the accepted repair scope, qualified assignment and current quality.
The handoff source must verify signed custody and return approval. The
financial sources must supply refund basis, recipient and current T02 hold
authority. E04 binds T02 hold authority to O07/O03 receipts and totals.
The Catalog decision read at
`GET /internal/v2/customization-requests/{request_id}/decision` and the
Eligibility operation lookup return committed decisions. The missing
customization provider must bind current assignment, consent and exclusive
grant use through Orders commit. Service Operations must supply the equivalent
fence for the accepted repair scope, qualified assignment and quality.
The Trust inspection and dispute reads supply current views. The missing
Trust provider must bind permission, inspection or assurance, refund basis
and reviewed hold decisions through Orders commit. Any custody proof source
must bind the signer, current recipient and approved return to the original
handoff. These prerequisites apply to E04, E06 and E09.

The current recovery operator can recover a pending brand job using
`POST /internal/v1/brand-jobs/operations/{operation_id}/recover` and read it
using the existing operation lookup. Orders checks the assignment under the
order lock and returns the currently assigned operator on pending reads. The
original operation and review deadlines remain intact. The source's
`job_operator_recovery_scope(tx, command, order, allocation, actor_id)`
checks the authenticated operator's current access and returns current job
scope for the original command. The operator resumes that command with its
original actor, operation, and grant binding.

Across the fenced HTTP boundary, the source returns its own facts, not a
second Orders snapshot. `locked_facts.py` defines the canonical Orders binding
used for these requests. The job scope adapter composes payment and stock
commitment locally. Sale policy returns inspection, vetted handoff or collection
facts. Agreement terms, business assurance and current role qualification have
separate verified sources. No source calls back into a locked Orders record.

The native work and quality authority routes require a Service Operations
service bearer. Work and quality derive the paid state, current watch commitment
and exact immutable job receipt and intake from Orders records. Work receipt
access and reviewer-only authority have separate purpose bindings so a payment
or quality readiness outage does not grant or block unrelated permissions.
The `service_job_actor_authority` source method supplies current assignment,
qualifications and the exact accepted quote and test plan, as appropriate to
each purpose. No Orders readiness read can supply its own assignment authority.

An authenticated Service Operations incident command at
`POST /internal/v1/service-work-holds` uses `Idempotency-Key` equal to
`operation_id`. The same order lock fences handover and payout. The read at
`GET /internal/v1/service-work-holds/operations/{operation_id}` returns the
immutable receipt to Service Operations or reports `operation_unknown`.
No activity implicitly clears a work hold. An exact, independently authorized
resolution consumes one hold and retains its original signed-service delivery
intent. Fulfilment remains blocked while that original receipt has not been
acknowledged. The service-work fence retains the admitted local facts through
the requested short deadline; it cannot authorize work on a declined scope.

The native payout-recipient boundary stores immutable verified versions in
Orders. Current reads and changes require a bearer and current scope; change
also requires `Idempotency-Key` equal to the operation UUID and an unused proof
of that exact destination. Identity attests `payout_recipient_access` and
`verify_payout_recipient_change` through `BT_IDENTITY_ORDERS_AUTHORITY_PATH`.
The former binds actor, subject, organization and purpose. The latter binds the
same identity and the complete change. Orders redeems each proof UUID once in
the version transaction. The journal binds the private destination in its own
reservation transaction and recovers the bound version even if the payee changes
its current destination. An explicit remote recipient provider still takes
precedence when configured.

The brand-jobs contract is registered as `orders.brand-jobs.v1` in
`contracts/registrations/L21.json`. The bundle maps the hyphenated package
directory to `bt_contracts.orders.brand_jobs` and includes all four
registered fixtures.
WIRE-L13 checks discovery and the packaged import. Brand-job receipts retain
`orders.brand-jobs.v1` as their schema version.

The Orders factory installs current providers and settlement guards at
construction. When the native launcher uses the shared factory, the registered
payments router installs the same composition during application startup,
before requests are served.

For a reassigned payout, the money policy evaluates the authenticated
replacement operator and must identify that operator as currently responsible.
The journal retains the original signed movement, destination, and postings.

Customization scope must identify the current execution grant by ID and revision.
The command supplies the same pair, and Orders checks that the ID differs from
the grant in the immutable allocation. Grant consumption uses the execution
pair from the command under the same transaction as the authorization receipt.
Release snapshots must match the kind derived from the locked order and retained
seller type before the journal evaluates inspection, assurance or job quality.

Job fee evidence retains the immutable job intake receipt for the exact order,
watch and accepted quote revision. The binding is recorded when both the
confirmed journal movement and the actual intake exist. The signed movement
keeps its original fee source. Later handoffs update current custody while
the selected fee operation retains the original intake reference and revision.

A reviewed T02 refund uses the existing dispute hold receiver. The recipient
port receives the exact `DisputeHoldBinding` and the original confirmed
attempt ID. It must return the simulated refund destination bound to that original buyer payment.
Under the order lock, Orders verifies the original buyer handoff and the
current approved return receipt. Recorded failure exceptions are handled
through the O08 refund command. The current money policy must authorize the
reviewed amount against the return receipt. Orders preserves the dispute
financial reference, derives a stable journal operation ID and returns it as
`refund_operation_id`. The hold
continues to fence payout until the signed simulator confirmation posts the
refund and records resolution of the original hold in the same transaction.
If a payout is already in flight, the refund remains pending for reconciliation.
The exact refund's own delivery investigation does not bar recovery after the
independent original remedy is reaffirmed. An unrelated review or hold still
blocks settlement and is never cleared by that refund.

A new sale checkout records the accepted listing, buyer recipient, delivery
address and exact window before starting payment. Historical orders are not
backfilled. A controlled return instruction from its decision owner identifies
the operation, revision and recipient party; Orders resolves the address from
the retained terms. Acceptance does not prove delivery. D24 cancellation
separately blocks new payment, outward fulfilment and payout. It can use only
an immutable D24 decision for a principal or job refund, with no refund of a
collected fee. Without the original payment outcome, verified return or
recognized incident, or the accepted job's independently verified unused
work and parts, the decision remains pending.

Assessment continuity starts from the immutable physical receipt and original
custodian. A repair that continues in that custody does not create a second
handoff; a later one identifies the actual prior custodian. Cancellation still
recognizes that carried receipt as transferred custody and cannot treat it as
pre-dispatch. The signed Service Operations finish-custody fence checks that
same current custody without a payment or work readiness claim. A successful
finished handback holds its own reviewed work and quality lease through the
native custody commit. The receipt lookup scopes the original row by order,
actor and organization before requesting authorization for that stored action.
Reading or retrying an exact historical receipt does not arm a new lease.
Actual enrolled return terms are compared to the
immutable native receipt without adding private addresses to the shared
locked-facts projection. Financial release requires a separate current lease;
reading a prior receipt never grants either kind of release. A controlled unrepaired handback returns
custody to the buyer, never to saleable stock. The already accepted assessment
fee remains on its original order: settle confirmed collection against the
handback, keep an unresolved payment under review, or retain the outstanding
duty for the buyer's saved simulated route. None of these states authorizes a
second assessment fee or holds back the buyer's watch.

The assessment fee review stores the signed exact intake assignment and its
source cutoff. The separate opening fence compares that scope, original
receipt, current physical watch and accepted fee under native locks, without
calling back into the opening writer. It holds the local facts durably through
its cutoff and does not itself record consent, collect money, or authorize
work. The acknowledgement writer still owns the current assignment and buyer
preference and checks them under its own lock before recording the receipt.

A new winner allocation retains its original support financial revision in
the allocation receipt. Orders sends subsequent canonical uncertainty or
resolution transitions to Communications in financial revision order. The
relay obtains the hold clock from the acknowledged Auction allocation, sends
UTC instants with `Z`, and retries the original event if that scope or the
receiver acknowledgement is unavailable. Older allocations do not acquire
new support history from a later payment read.
