# Private inspection v1

`v1.py` defines strict immutable schemas for the command, the Orders source Trust reads, and every answer.
Amounts are integer USD cents.
Provider instants must include an offset and are normalized to UTC.
A source is usable from `checked_at` and strictly before `valid_until`.

## Served operations (Trust)

| Operation | Purpose |
| --- | --- |
| GET /v1/private-inspections/assigned?offset=N | The signed-in expert's assignments, with result state and evidence count (`Assigned`) |
| GET /v1/private-inspections/{subject_id}/workspace | Current command bindings and the expert's evidence references |
| POST /v1/private-inspections/{subject_id}/evidence | Raw JPEG, PNG or PDF body, at most 5 MB; headers `Idempotency-Key`, `X-Content-SHA256`, `Content-Type`; returns `Evidence` |
| GET /v1/private-inspections/{subject_id}/evidence/{reference} | The stored (metadata-free) file as `content_base64` and `media_type` |
| POST /v1/private-inspections/results | Submit `Submit`, at most 16 KiB; returns `Receipt` |
| GET /v1/private-inspections/operations/{operation_id}?subject_id=... | Recover the same actor's acknowledgement |
| GET /v1/private-inspections/{subject_id}/current | Current result facts after rechecking authority and every binding (`CurrentResult`) |
| GET /v1/private-inspections/{subject_id}/return-readiness | Whether the failed watch may go back to the seller |
| GET /v1/public/private-inspections/watches/{watch_id} | Public watch-page fact (`PublicResult`): a latest passed result only, cacheable for 15 seconds |

Every private answer is `Cache-Control: no-store`.
Errors are `{"error": {"code", "message": {"en", "ar"}}}`; codes include `denied`, `not_found`, `prerequisites_required`, `retained_economics_required`, `business_assurance_route`, `stale_revision`, `operation_conflict`, `operational_decision_required`, `evidence_invalid`, `evidence_limit`, `request_limit` and `unavailable`.

## Orders source

Orders composes `OrdersSource` from the assignment, exclusive watch commitment, paid-held payment, the expert's signed custody receipt and the retained economics.
Trust adds the actor, independence, proof and checklist revisions and the stored evidence references to form `Source`.
Every recorded result keeps that `Source`, including the Orders order reference Orders reads back.
The actor comes from Identity, never from a body field; `organization_id` is always null for a private inspection.

## Results and money

A business seller is refused with `business_assurance_route`, never passed.
A pass is only an inspection prerequisite; buyer handover and payout still need their own current Orders decisions.
Failed and inconclusive results block both.
Only a failure publishes `trust.seller-charge-required.v1` and `trust.buyer-watch-price-refund-ready.v1`; refund readiness covers the watch price only, never fees.
Decision 306 = 1: the failure charge is the 5% seller commission only, the return trip is 0 and must be accepted as 0, and the return waits for support.
A retained sale quote carries no return charge line; Orders reports that as 0 and accepted, and refuses any other amount.
Return readiness needs a current confirmed collection bound to the same watch, revisions and custody receipt, plus a custody instruction; an unknown collection answers `collection_unavailable`.
A failure cannot be replaced by an ordinary pass; inconclusive may be followed by a new decision at the current revision.
The public watch-page fact publishes a pass only; when the latest result is failed or inconclusive it reads as no result.
Outbox payloads carry ids, state and revision only, with stable event ids; consumers deduplicate and re-read current facts.
