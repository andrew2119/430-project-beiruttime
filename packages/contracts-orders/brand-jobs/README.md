# Brand jobs v1

The private command and operation lookup are defined in `contract.py`. Requests contain references only, never evidence or payment credentials. Current provider reads must be authenticated, scope checked and bounded to two seconds. Missing facts remain unavailable. A projection cannot authorize execution.

Authorization consumes a serialized current scope through the canonical Orders commitment owner. Its `authorize_once(command, scope)` must recheck all source revisions, consume the execution grant for customization, retain the existing exclusive watch allocation, and atomically persist one job, its operation receipt and outbox event. It must never create a second allocation or journal. A repeated operation returns the original result; changed content conflicts. A timeout requires lookup with the same reference. The local receipt store is durable retry coordination, not financial or custody authority.

Native customization commands supply `execution_grant_id` and `execution_grant_revision`.
The current scope supplies the same pair for the single-use execution grant.
Its ID must differ from the grant consumed when allocating the watch.
The authority consumes the exact execution grant under the authorization transaction,
and the immutable receipt retains the pair in `binding`.
Repair uses its accepted paid-service scope.

Repair uses the separate paid-scope operation with an accepted S02 service scope and O03 held payment. It does not require customization approval, eligibility or customization consent. Ordinary repair still requires current service permission, qualified assignment and exclusive allocation. Material scope change requires new explicit acceptance.

Responses use schema_version, operation_id, subject_id, watch_id, actor_id, organization_id, expected_revision, state, revision, pending_reason, next_actor and next_review_at. States are authorized, denied, stale, pending and unavailable. Pending references and their original pending reasons remain stable after restart. A stale revision binds the submitted command to its original receipt and recovery deadlines. Scoped lookup and exact replay return that receipt. A refreshed command requires a new operation reference. Lookup checks the current recovery assignment. Reads recheck current identity and business scope before returning a receipt. No response grants authority to release funds. Release belongs to Orders and requires actual current quality pass, actual receipt, the 168-hour elapsed window and no dispute or incident hold.

Orders registers the native PostgreSQL adapter. Connected acceptance requires the current source counterparts and transaction, outbox and restart proof.

Canonical `lookup_operation(command)` resolves the immutable original job and assignee with the exact command binding and source revision, or no recorded effect. Scoped lookup and exact replay return pending with reason `assignment_changed` when the current assignment differs or the assignee is no longer qualified. The original receipt remains stored under the same operation ID and is returned when the current qualified assignment matches again. Starting work requires a current qualified assignment.

New native authorization receipts include the canonical `order_id` and the
`payment_operation_id` and `payment_revision` from the paid funds resolved
under the Orders lock. The
receipt keeps the submitted command in `binding`, including any omitted
payment inputs. Lookup and replay return the saved receipt. Receipts recorded
before these fields were introduced retain their original shape.

`assign_recovery(command)` durably assigns a specific operator, next action, escalation recipient and authoritative UTC opening instant once per binding. Held receipts retain this assignment, the 24-hour first-response deadline and 48-hour escalation deadline across reads, retries and restart. The recovery owner performs response and escalation; missing assignment availability is unavailable, never an invented operator. These producer integrations and scheduled execution remain connected proof owed.

Repair commands freeze the acceptance reference and accepted total through `repair_binding(command, acceptance)` before any pending response. Use that exact binding for authorization and lookup. Payment operation, payment revision and order are current source facts rechecked by the canonical operation, rather than values appended when payment becomes held. Optional caller-supplied payment bindings remain immutable and must match current facts.
