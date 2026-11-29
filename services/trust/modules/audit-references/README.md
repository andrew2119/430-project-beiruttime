# Trust audit references

`module.json` mounts `routes.py:router` in the Trust runtime, and `routes.py:run` closes its identity client when the runtime stops.
It answers the Communications audit read adapter with the `bt_contracts.comms.audit_references` contract and owns no table, column, index or migration.

## Routes

- `GET /internal/v1/audit-references` answers an `OwnerPage` for one business with `Cache-Control: no-store`.
- `GET /internal/v1/audit-references/operations/{operation_id}?organization_id=&expected_revision=` answers 404.

A wrong query answers 422 before identity is asked.
Identity answers the reader on every request (`BT_IDENTITY_URL`, 0.4 seconds, no retry); identity out of reach answers 503.
The reader check is the shared `may_read`: an operator holding `audit.references.read` at platform level, or in a grant for the asked business.
Anyone else answers 403.

## What is reported

Nothing yet, and the page says so plainly: no items, a total of 0, revision 1 and no next page.
Moderation cases are kept per listing, and the business a listing belongs to is kept by Catalog, so no Trust record names a business on its own.
A listing asked at any revision other than 1 answers 409, so a reader never mistakes an older empty page for a current one.
The revision moves when a Trust record that names its business is reported here.
