# Independent private-watch inspection (served)

Trust serves this module on its own PostgreSQL database (`module.json`, migration `L18_0001_private_inspection.sql`).
The assigned independent expert lists their assignments, uploads photo or PDF evidence, records one checklist result, and Trust publishes a latest pass as the watch-page fact (a failed or inconclusive result reads as no result).
Seller verification and business assurance are separate purposes; a business seller gets the business-assurance route, never a pass.

## What Trust reads

Identity answers who is signed in and whether they hold `private-inspection.perform`.
Orders answers, with the expert's own token, the current source for one assignment (`GET /internal/v1/private-inspections/{subject_id}/source`), the expert's assignment page (`GET /internal/v1/private-inspections/assigned?offset=N`) and the simulated failure collection (`GET /internal/v1/private-inspections/collections/{operation_id}`).
Orders answers 403 for anyone but the assigned expert and 409 until the expert has signed the custody receipt.
Each dependency call has a 1.2 second deadline; missing, malformed or expired facts are `unavailable`.

## Rules

- Decision 306 = 1: a failure charges the seller the 5% commission only, the return trip is 0, and the return waits for support.
- A failed result is final for this ordinary operation; a later answer needs a separate reasoned operational decision.
- A pass is only an inspection prerequisite; Orders still owns buyer handover, payout, refunds and every money movement.
- Evidence: JPEG, PNG or PDF, at most 5 MB each and 12 per assignment; the file must be whole and match its declared type and checksum.
  JPEG application segments 1-15, comments, JFIF extensions and anything after the end of the image, and PNG text, EXIF and time chunks, are removed before storage, so no photo place, device or time survives.
  A turned photo keeps one EXIF value, its orientation; the ICC colour profile and the Adobe colour marker stay.
  A PDF is stored exactly as uploaded.
- Operation references are global; the same reference with a different command is refused, an identical retry returns the stored acknowledgement.
- Outbox rows (`l18_inspection_outbox`) carry only ids, state and revision, never reasons or evidence.

## Live setting

Trust needs `BT_REQUEST_BODY_LIMIT=5500000` so a 5 MB evidence upload reaches the module's own limit.

## Undo

The migration only creates tables. To undo it, take a verified backup first and remove the module folder from the deploy (otherwise the next start re-applies it):

```sql
DROP TABLE IF EXISTS l18_inspection_outbox, l18_inspection_evidence, l18_inspection_operations,
  l18_inspection_history, l18_inspection_results;
DELETE FROM migration_ledger WHERE step_id = 'L18.private-inspection/L18_0001_private_inspection.sql';
```
