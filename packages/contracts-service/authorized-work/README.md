# Authorized work v1

Private commands and operation lookups use the same actor, organization, job and watch partition. No public projection, event or preview includes notes, readings or part references. No file upload is accepted here; restricted evidence stays with its permission-scoped producer.

The immutable command binds current source, retained quote and policy revisions. Orders must validate current identity, business capability, assignment, accepted lines, canonical watch commitment, custody and held payment on every read and write. A declined quote permits only controlled unrepaired return. Historic retained economics confer no execution permission. All active money remains retained integer USD cents in Orders; this module never charges or owns balances.

`POST /v1/authorized-work/commands` and `GET /v1/authorized-work/operations/{operation_id}` are the composition boundary, mounted in Service Operations for the business named by `organization_id`. `GET /v1/authorized-work/subjects/{subject_id}`, `GET /v1/authorized-work/subjects/{subject_id}/observations` and `GET /v1/authorized-work/jobs` are the scoped reads. `GET /v1/authorized-work/mine/{subject_id}` answers a job's own customer with each recorded step and its time, and never the business's notes. Responses contain schema_version, operation_id, subject_id, watch_id, actor_id, organization_id, expected_revision, state, revision, pending_reason, next_actor and next_review_at. States are recorded, pending and paused. A duplicate with different bytes conflicts. Unknown results retry the exact operation.
`GET` and `POST /v1/authorized-work/subjects/{subject_id}/quality` read and record the shop's quality check for a job. A member with the business's jobs permission who recorded none of the job's work notes the tests run, the condition, the fit and the returned parts, once every agreed line has recorded progress and while the job is paid, not paused and has the watch. A failed check reopens the job until a later check passes. Work that passed is not checked again unless more work is recorded or the agreed price changes, and until then its item in `GET /v1/authorized-work/jobs` carries `quality_passed: true`. The check does not confirm where the watch is or who holds it, and it releases no money. Refusals are `work_not_complete`, `already_passed`, `own_work`, `stale` and `unpaid` (409) and `denied` (403). Checks are kept in one further table, `l19_authorized_work_checks`, with its own downgrade.

Refusals are typed: `denied` (403), `stale`, `expired`, `unpaid`, `custody_not_current`, `commitment_not_current` and `paused` (409), and `unavailable` (503) when Orders does not answer in time. Only the pre-write refusals listed below keep a rejection receipt and return `not_applied:true`.
Orders answers every current fact through `GET /v1/work-authority/jobs/{order_id}` and records holds through `POST /v1/work-authority/jobs/{order_id}/holds`; a hold records only that work, handover and payout are held and never moves money.
`POST /v1/work-authority/jobs/{order_id}/received` records the arrival of the customer's watch once, for a member with the business's jobs permission, and moves no money.

The provider implements `authorize(command, actor_id, organization_id, now)` and `hold(command)`. Calls have a two-second deadline. A hold response must bind operation/job/watch/source revision and durably block work, handover and payout while invalidating old quality. The operation intent and pending pause survive restart before any remote hold request. Reconciliation resends the same operation; conflicting receipts remain pending. Missing provider, timeout or malformed authority never confirms work. Current authority is rechecked even on duplicate and lookup.

Observations use UTC instants, never civil appointment inputs. Required lines must all have actual progress before local completeness is true; completeness is never quality, receipt or release permission. An incident retains previous observations and original condition at the custody producer. No local resume command removes a pause. Renewal and incident resolution belong to current Orders authorization and a subsequent versioned composition.
The job list shows a job as held from the moment its pause is stored, even while Orders has not yet confirmed the hold.

Connected prerequisites C14, S02, O05 and O06 remain deferred. Local fixtures prove only this boundary. Re-run denied, stale, lost-response, duplicate and restart cases with actual providers before connected acceptance.


`context(subject, actor, organization, now)` is the provider's current assigned private-read check, independent of historic work execution permission. It returns Authority for that exact scope and a verified responsible_actor_id. `authorize` additionally validates execution and the responsible next actor. A scoped historic lookup does not demand that its old quote is still current. Local pre-write stale/deadline rejections retain immutable rejection receipts; only these return not_applied, allowing a reviewed fresh command. An uncertain receipt never clears the reference. Conflicting durable hold revisions remain pending for reconciliation.

The store keeps its operations, rejection receipts and job revisions in three new PostgreSQL tables added by the module's own L19 migration, with a matching downgrade. A pending hold reconciles when the same operation is sent again; there is no background scheduler. Escalation is due 48 hours after a held observation without progress; the responsible next review is bounded to 24 hours. No claim of automatic escalation delivery is made by this module.

The feature declares `/business/work` and the customer page `/care/jobs` in its local delivery contract and uses the shared page composition. Shared shell and private read-scope adoption remain deferred to their owner. No second scope provider is mounted here. The reads are `authorized-work.v1` keyed by current access fingerprint and subject, and `authorized-work-history.v1` with the same partition plus offset. Both use open-only warming and zero freshness; retained answers are suppressed on confirmed access denial. First-frame, arrival, measured size and connected navigation proof remain deferred until shared composition is available.

Retained hold intents reconcile through the identical command reference and immutable body after a current assigned private custody check for actor, organization, job and watch. Changed current quote, policy or source revisions do not rewrite or strand the original hold bindings. New observations still require current revision authorization. Denied access and a changed watch block reconciliation.

A wrong responsible-person reference is a definitive `responsible_actor` rejection. Its immutable rejection receipt survives restart and returns `not_applied:true`; correction uses a new operation reference. Existing uncertain operations retain their original reference and body.

Loss and damage use the current assigned private custody check through `context`, including pending payment and declined unpaid jobs awaiting controlled return. They retain exact scope/revision bindings and responsible-person checks, but do not require execution permission or held payment. Missing current custody, expired permission or denied scope cannot record an incident. Progress and material changes continue to require current execution authorization and confirmed held payment.

Progress rejected because the job is paused receives a durable immutable rejection receipt with `not_applied:true`. The draft may then be corrected under a new operation reference, including reporting another incident; the paused job remains paused. Uncertain operations keep their original reference.

New observation preparation obtains a fresh scoped server response for the observation instant and one-hour next review. Before and after readings carry separately entered UTC instants, checked against that response and again against command admission time. Preparation failure sends no command. The prepared command retains all instants and its operation reference unchanged across retries and language changes.

The job list keeps a job whose payment time ran out while the business has the watch; no work can be recorded on it.
Its `payment_state` is `expired_review` while a payment is still being checked, and `expired` once the job has lapsed.
Each listed job names its request in `request_id`.

## Consent withdrawn: the held state of a customization job

When Eligibility tells Orders a buyer withdrew consent (`eligibility.consent-withdrawal-requested.v1`), Orders holds every unfinished customization job for that buyer, request and request revision through the same hold record, with the kind `consent_withdrawn`.
Orders then sends `orders.consent-fenced.v1` (consent_id, revision) back to Eligibility; this happens only after the holds are stored.
Allowed moves for a job held this way:
- No further work steps: a work step is refused as `work_held` (shown to the web as `paused`).
- The existing cancellation operation still applies. Nothing is cancelled, refunded or deleted by the hold itself.
- The hold is lifted only by a new request revision with fresh consent, never by hand. A new customization job for the same request revision is refused (`consent_withdrawn`).
- Repair (service) jobs are never held by a withdrawal.
The jobs list (`GET /v1/authorized-work/jobs`, from Orders `GET /v1/work-authority/jobs`) carries `held`, `hold_kind` (`consent_withdrawn`, `loss`, `damage`, `material_change` or null) and `held_since` (ISO time or null) on every item.
