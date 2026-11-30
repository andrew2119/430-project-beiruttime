# Private visits v1

A customer asks a service business for a visit at a Beirut time, and only that business confirms it.
A visit conveys no custody, work, payment, allocation or release authority.

## Endpoints

- `GET /v1/appointments/context`: the bindings and business name a new request would use, or a null binding when no service choice is saved.
- `POST /v1/appointments/commands`: request, reschedule, confirm or cancel, at most 4096 bytes, no files or notes.
- `GET /v1/appointments/operations/{operation_id}`: the outcome of the caller's own earlier change.
- `GET /v1/appointments`: the customer's own visits, upcoming first, at most 100.
- `GET /v1/appointments/business?organization_id=...`: upcoming visits of one business for its current staff, at most 500.

## Who may do what

The customer's saved service choice supplies the subject (its stable reference), the business and the source revision.
Only that customer requests or reschedules, and only while the choice names the business.
Only staff with the current job permission of that business confirm, and never their own request.
The customer who owns a visit, or staff of its business, may cancel it, also after the saved choice or the business standing has changed.
A customer may hold at most five open upcoming visits with one business.

Listed visits never say who the customer is or which person confirmed.
Requests appear on a business list only while the customer still names that business and the time has not started; confirmed and cancelled times stay listed until they pass.

## Times and repeats

The server resolves Asia/Beirut with its time-zone database.
A missing civil time returns `missing_time`; the person chooses another time.
A repeated civil time returns `repeated_time` with both instants and requires an explicit choice.
No clock shift happens automatically.
Request and reschedule must be in the future, duration is 15 to 120 minutes, and touching end and start boundaries do not overlap.
A confirmed overlapping time at the same business refuses another confirmation.

Confirmation binds the exact stored purpose, time, duration and revisions; saving the same business again does not strand a request.
A second request for a start time the customer already holds there returns `already_requested`.
Reschedule returns a requested visit and clears confirmation.
Cancellation is final.

Each operation reference binds the whole command and its actor.
An identical retry returns the first receipt, also after the business standing has changed; a different command with the same reference returns `duplicate_conflict`.
A lost answer is recovered by looking up the operation or sending the same command again.
Receipt and current record are saved together.
