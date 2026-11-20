# Maintenance requests v1

Submission records reported symptoms, known modifications, private photo references and limited assessment permission. It does not book an appointment, confirm receipt, establish a diagnosis or authorize execution. A destination must support the exact brand and intervention at the current capability revision.

The provider's `current` operation rechecks current identity, ownership, business and brand/intervention permission, exclusive watch commitment and each photo's owner, type, size and retained access. At most ten files of 256 KiB each are accepted. Metadata stripping and safe-photo declaration remain prerequisites; no pixel detection is claimed. Missing facts return pending; permission denial returns denied; changed revision returns stale. Dependencies have a 1.2-second budget. The transaction factory serializes operation admission, bounds lock waits and commits request, receipt and outbox together. Retry or lookup uses the original operation reference, actor and business. Conflicting reuse denies. Current authority is checked before replay.

The module leaves are additive. Shared runtime registration, provider integration, database rollback/restart and outbox delivery proof remain deferred to composition. A local fixture is never authority for payment, custody or execution.


The current-authority response has its own strict schema. It echoes actor, subject, operation, watch, organization, brand, intervention and current revisions; every permission flag must be a literal boolean. Context exposes only current eligible destinations. Private photo preparation rechecks watch/business access, validates bytes and declared type, strips metadata, bounds count/size and durably deduplicates its own operation before returning a reference. The injected identity resolver uses the current identity contract; no local credential interpretation is introduced. No provider is installed by default.

After current permission checks, an identical committed operation returns its durable receipt before comparing source revisions for new admission. A conflicting transport response is resolved through authenticated operation lookup; unavailable lookup preserves the original reference. Changed revisions never turn an uncertain committed submission into a new request.
