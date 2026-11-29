# Orders audit references

`module.json` mounts `routes.py:router` in the Orders runtime, and `routes.py:run` closes its identity client when the runtime stops.
It answers the Communications audit read adapter with the `bt_contracts.comms.audit_references` contract and owns no table, column, index or migration.

## Routes

- `GET /internal/v1/audit-references` answers an `OwnerPage` for one business, newest first, with `Cache-Control: no-store`.
- `GET /internal/v1/audit-references/operations/{operation_id}?organization_id=&expected_revision=` answers one `AuditReference`.

A wrong query answers 422 before identity is asked.
Identity answers the reader on every request (`BT_IDENTITY_URL`, 0.4 seconds, no retry); identity out of reach answers 503.
The reader check is the shared `may_read`: an operator holding `audit.references.read` at platform level, or in a grant for the asked business.
Anyone else answers 403.
A listing asked at an older revision, or a lookup at another revision, answers 409; an operation the business does not have answers 404.
Each read is one read-only snapshot with a 400 ms statement limit, so it ends inside the adapter's 0.9 second wait; a database failure answers 503.

## What is reported

Only changes a person made for a known business are reported; rows a service wrote on its own, and sales with no business, are left out.

| Record | Operation | Outcome and reason |
| --- | --- | --- |
| `l08_audit`, a person's change to an order or a watch | the row number in the fixed form `0b08a0d1-0000-4000-8000-<row number in hex>` | accepted; `review_recorded` for a custody proof read, otherwise `record_changed` |
| `l13_cancellation_receipts`, accepted | the cancellation operation | accepted, `record_changed` |
| `l13_cancellation_receipts`, declined | the cancellation operation | denied, `review_recorded` |
| `l13_cancellation_receipts`, refused because the business changed | the cancellation operation | denied, `scope_changed` |
| `l13_cancellation_receipts`, refused for another reason | the cancellation operation | denied, `record_changed` |
| `l13_cancellation_receipts`, waiting for a decision | the cancellation operation | pending, `awaiting_owner`, with the responsible person and the next review time |

The business of a change is the business of its order, or of its watch.
The page revision is one more than the number of references the business has, so a new reference moves it.

## Limits

`l08_audit` has no business column or index, so each read joins it to orders and watches; with no index on the time, the cost grows with the whole history.
The 400 ms statement limit turns a slow read into a 503 rather than a late page.
