# Current moderation contract

Reports and reasoned decisions retain the v1 command and event shapes. Commands
require a stable Idempotency-Key; case commands also require If-Match. Conflict
returns 409, missing revision 428, denied access 403 and unavailable sources 503.
A timeout remains uncertain. Retry the same payload and reference.

GET /v1/moderation/operations/{operation_id} returns only the current actor's
receipt, after current case access is rechecked. Missing receipts return 404;
absence does not establish failure. Receipts are retained atomically with changes.

POST /v1/moderation/cases/{case_id}/follow-up requires moderation.assign and binds
its caller as responsible operator without granting evidence access. The body is
{reason,next_action}. First response is due within 24 hours of creation and
escalation after 48 hours without progress. Recording a follow-up is not progress
on a decision or downstream application.

Appeal reviewers must differ from every earlier decision maker, the reporter and
the content owner. Release and follow-up permissions never grant evidence access.
Queues contain metadata only and return server totals with bounded pagination.

Outbox delivery is transport acknowledgement only. Application remains pending
until an authenticated source-owned application receipt is recorded. Inspection, quality, custody and money remain source-owned.

POST /v1/moderation/v2/cases/{case_id}/application-receipts accepts
ApplicationReceipt with schema_version trust.moderation.application.v2. A service
credential must have the trust audience and service purpose; its subject must be
catalog for listings, identity for users or communications for messages. The
receipt binds the exact decision event, decision revision, target and action and
confirms preserved transaction duties. It acknowledges application, never transport.
The source must retain any other live restriction when applying reinstatement.
A matching repeated event returns the retained acknowledgement, including after
later decisions. A changed payload conflicts with 409. A new stale event/revision
returns 409; wrong source or purpose returns 403, invalid credentials 401 and
missing authentication configuration 503. The receipt and progress timestamp are
atomic. A lost response retries the identical event and payload. Case detail reads
acknowledgement only for its latest decision event; appeals remain independent.
Historical decisions without a retained decision revision require reconciliation.

Duty coverage is retained in moderation_duty_operators. Deployment supplies current
permitted operator identifiers through the database setting
trust.moderation_duty_operators before the responsibility migration. Existing
responsibility and next actions are preserved; missing values are backfilled with
independent coverage. Missing coverage blocks migration. New reports select an
operator distinct from reporter and content owner within the report transaction;
no coverage returns 503 without creating a case or operation receipt. The roster
must be maintained when operator permission changes. Coverage configuration and
permission-revocation integration require connected verification.

Before new assignment, the bounded identity read
GET /internal/v1/moderation-coverage/{operator_id} must return
{operator_id,current:true,permissions:["moderation.assign"]} for that exact person.
Any missing, denied, stale or unavailable answer returns 503 without admission.
This proposed provider read is a development boundary; absent implementation
remains unavailable. Deployment must validate current backfill coverage before
applying the migration. Connected revocation and migration proof remain owed.
