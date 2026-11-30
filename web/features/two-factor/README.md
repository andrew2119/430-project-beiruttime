# Account security composition

`SecurityView` uses the canonical page geometry, cards, fields and buttons.
A guest sees the shared sign-in wall and returns to this page after signing in.
A signed-in member reads their own status, sets up an authenticator app and saves ten recovery codes once.
The Identity service supplies the provider, so the page never creates a second shell or provider.
`SensitiveProofForm` accepts the protected operation's exact current scope and returns only a scoped proof.
The service proves only a private seller's own payout recipient today and refuses every other scope, so this page offers no code check of its own.
Its consumer still needs authoritative capability checks and durable consumption.
A proof-ready message is not an accepted payout change or review.

Status uses `['two-factor-status-v1', access_fingerprint]`, with no secret material in the answer. The read is open-only with zero freshness. The transport projects only schema, revision and status into shared memory. A successful setup or confirmation writes that same projection into the kept answer, even after the page was left, so a later visit never names an older revision. Factor secrets, codes, passwords, exact pending commands and their results live only in the mounted form. Access changes replace the form; locale changes retain it. Uncertain mutations retain their immutable command for retries and disable editing until resolved. Code lists are finite ten-item private results, not paginated public data.

The six shared delivery methods apply as follows:

- Route readiness belongs to the root destination owner; this feature adds no private prefetch engine.
- Intent data warming is disabled for security reads. Merely hovering must not request private factor state.
- Kept status answers use the root access-partitioned memory; secrets are never retained there.
- Refresh keeps the existing answer visible while requesting current status. It grants no command authority.
- Loading placeholders appear only before the first status answer. Unavailable reads expose a retry action.
- The first server frame contains the canonical header; no feature arrival animation or first-frame performance claim is added.

The owned `/account/security` page mounts `SecurityView`, and the delivery contract in this folder declares its shared status read.
Setting up a factor and every proof ask for the current password in the same request.
An unfinished setup keeps its form, because the service allows a new one ten minutes after the last began.
Recovery support has no connected interface; the visible recovery text says an unused recovery code works once in place of the authenticator code, and that there is no online reset yet.
Do not replace that text with a presumed successful request.
