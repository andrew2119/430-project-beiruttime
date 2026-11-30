# Request assignments (L17)

Brand staff choose who handles a submitted customization request: an assessor, an approver, a quality reviewer and a recovery operator.
Catalog keeps the choice; this module retains each choice as one operation and delivers it until Catalog answers.

## Routes

- `GET /v1/customization-assignments/{request_id}?organization_id=` returns the request's current binding, the brand staff who may be chosen (never the buyer) and the latest choice.
- `POST /v1/customization-assignments/{request_id}?organization_id=` with an `Idempotency-Key` header and `{request_revision, expected_binding_revision, assessor_id, approver_id, quality_reviewer_id, recovery_operator_id}`.
  It answers 200 once Catalog keeps the choice, 202 while delivery is still pending, and 409 when Catalog refuses it.

## Rules

- The caller must hold `business.jobs.write` for the request's brand; any such member may assign, not only the owner.
- The assessor, approver and quality reviewer are three different current job staff; the recovery operator may be one of them.
- The buyer is never assigned, even when they also work for the brand.
- The buyer's watch must already be linked; a request about a seller's base watch has no linked watch and cannot be assigned.
- Revisions must match Catalog's current request and binding; a stale choice is refused before anything is kept.

## Delivery

`relay.py` leases pending rows and posts the same operation to Catalog's internal assignment endpoint.
A lost answer leaves the row pending, and the retry repeats the exact command so Catalog replays its kept answer.
`source_revision` grows by one per request, and a new choice waits while an earlier one is still pending.
