# Service Operations audit references

`module.json` mounts `routes.py:router` in the Service Operations runtime, and `routes.py:run` closes its identity client when the runtime stops.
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

| Record | Operation | Subject | Outcome and reason | Reference |
| --- | --- | --- | --- | --- |
| `technical_intake_audit`, an intake opened, changed or given a file | the audit row | the intake's order | accepted, `record_changed` | the intake record |
| `reduction_operations`, requested or recorded | the reduction operation | the result's subject | accepted, `record_changed` | the reduction record |
| `reduction_operations`, unresolved | the reduction operation | the result's subject | pending, `awaiting_owner`, with the responsible person and the next review time | the reduction record |
| `l25_fit_operations`, recorded | the fit operation | the result's subject | accepted, `record_changed`, at the time of its outbox row | the fit operation |

The business is the intake record's, or the operation's own.
The page revision is one more than the number of references the business has, so a new reference moves it.
Reduction and fit operation ids come from the request; should one id appear in two sources, the earlier source in the table keeps it, so a page never repeats an id.

## Limits

None of the three sources has an index on the business and time, so each read scans them; the 400 ms statement limit turns a slow read into a 503 rather than a late page.
