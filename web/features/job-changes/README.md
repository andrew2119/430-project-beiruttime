# Material change review

The feature delivery contract declares /business/job-changes.
The page uses the shared foundation layout, and its two reads are defined in `read.ts` and asked through the shared page read hook.
`page-boundary.ts` is no longer imported; its removal is owed.

The page uses the existing shell, PageFrame, PageHeader, Card, State, Button, Textarea and bidirectional references. Locale is absent from component keys and command identity. Reason and uncertain request bodies stay in mounted memory; no browser persistence is used. Identity, business or subject changes remount private forms. No files or passwords are requested here.

Read keys are job-change-operation plus current access fingerprint, business and operation; job-change-review binds the subject and any operation being accepted. Current private reads use the shared request deadline and no-store policy. Failed current reads hide retained private details. First loading shows the shared state face; refresh keeps previously loaded content only while the current access binding remains valid. There is no additional arrival motion or query provider.

Ready-before-press and data-on-intent warming are deferred to the route owner because private warming requires current scope. Kept answers use the existing root query cache, never as command authority. Content during refresh, first-load-only placeholders and one shared arrival are composed through existing boundaries. Per-page size measurement, first-frame rendering and newer source speed behavior remain unmeasured source-version gaps. No speculative speed claim is made.

Runtime registration and the current review provider are required before this route can serve a connected journey. Unsupported responses show unavailable with the same-reference recovery action. No fixture is loaded by this page. Actual desktop and 390 by 844 geometry, both themes and languages, keyboard/focus, long mixed text and physical phone proof remain required. This single-record route has no list or invented counts; paginated job discovery remains with its existing owner.

The `/business/job-changes` route shows `not-available.tsx` until the server part is connected.
`view.tsx` and `read.ts` hold the working screen for that time and are not mounted by the route.
