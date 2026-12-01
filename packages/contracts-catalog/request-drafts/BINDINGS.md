# Current request bindings

Submitted configuration and content revisions remain unchanged. Current watch and
responsibility are separate, versioned facts; a watch reference never binds them.

Orders publishes `POST /internal/v2/customization-requests/{id}/owned-watch` only
from an actual owned-watch operation. Its signed service identity must be `orders`.
The exact WatchBinding command contains operation_id, source_revision,
expected_binding_revision, request_revision, buyer_id, brand_id and watch_id.
Service Operations publishes `/assignment` from the current responsible assignment
operation, with its own signed service identity. AssignmentBinding adds assessor_id,
approver_id, quality_reviewer_id and recovery_operator_id. These are authoritative
producer commands, never browser declarations. Producers must serialize current
ownership and assignment admission with publication; source_revision is monotonic
per request and producer. Retain and retry the identical operation after a lost
response. A reused operation with different content conflicts.

Assessor, approver and quality reviewer must differ, and none of the assigned
people may be the buyer. Changing the watch clears all assignments. Pending or
approved decisions prevent rebinding until reconciled. A source revision or request
revision mismatch requires a fresh read. No historical submission is rewritten or
backfilled from free text.

Authenticated source services can read `/internal/v2/customization-requests/{id}/bindings`.
Authorized buyers and current brand staff can read `/v2/customization-requests/{id}/bindings`
and `/bindings/revisions` (the latest 100 immutable binding revisions). The decision
module reads watch_id and recovery_operator_id from the current request row.

Pricing reads current record access at
`GET /internal/v1/customization-requests/{id}/access?actor_id=...&organization_id=...&expected_revision=...`
(RS256 service token, aud catalog, pricing only).
It echoes actor_id, organization_id, request_id and request_revision.
`allowed` is true only for the request's brand and an actor who is not the buyer.
`assignment_current` is true only when `allowed` is true, the actor is the retained
assessor, approver, quality reviewer or recovery operator, and the latest Service
Operations assignment receipt records the current request revision. The receipt
and request are read together. A correction makes the old assignment non-current
until Service Operations publishes an assignment for the new revision.
A request revision other than expected_revision answers 409; an unknown request answers 404.

Connected publication from owned-watch and responsible-assignment operations, and
current binding fencing in the decision lifecycle, require the respective source
and decision changes. Until those are connected, absence remains unavailable.
