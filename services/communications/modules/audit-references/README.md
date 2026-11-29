# Operational audit read adapter

`module.json` mounts `routes.py:router` in the Communications runtime, and `routes.py:run` closes its bounded clients when the runtime stops.
The versioned contract package `bt_contracts.comms.audit_references` carries the models and the shared reader check (`owner.py`).
No database, migration or financial journal is owned here.

The identity dependency authenticates each read before and after the bounded owner calls.
A reader is an operator who holds `audit.references.read` either at platform level, for any one business, or in a grant for the asked business.
Owners independently enforce the same reader check on every page and operation lookup.
Each source is called once, with no retry or fallback.
An owner's answer becomes the source's state: 202 is pending, 401 and 403 are denied, 409 is stale, and anything else it cannot vouch for is unavailable.
A 404 on a lookup is the owner saying it has no such operation, so the lookup reads as empty; a listing is always answered, so its 404 reads as unavailable.
The owners are reached at `BT_TRUST_URL`, `BT_ORDERS_URL` and `BT_SERVICE_OPERATIONS_URL`, or at `http://<owner>:8000` when unset.
The adapter validates the whole owner envelope, exact reader, query, organization, source revision, row scope, timestamps, totals and pagination before exposing references.
Exceptions and private owner error bodies are never included in responses.
