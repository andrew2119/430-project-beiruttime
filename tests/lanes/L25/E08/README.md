# Phone journey contract checks

Run `node --test tests/lanes/L25/E08/contract.test.mjs` from the repository root. This directory contains development contracts, synthetic responses and an executable acceptance matrix. It does not register routes or provide transaction authority. The success response is a synthetic contract example, never a seeded payment, bid or inspection.

`contract.mjs` publishes the versioned envelope, operation lookup, retry bounds and bilingual recovery vocabulary. `fixtures.mjs` supplies deterministic success, denied, stale, timeout, duplicate and lost-response examples. Reconciliation compares current identity, business, access, assignment, retained quote, policy and source revision before displaying a response, including when confirmation is missing. Assignment changes purge private state. Quote and policy changes deny reconciliation. Assignment and quote identifier/revision pairs are required; explicit null pairs mean inapplicable scope, never omitted authority. Policy revision is always required. Receipts echo these bindings and carry the current result revision, which cannot precede the source revision. These pure checks exercise the consumer model only; real authorization stays with each producer. No offline bid or payment queue is provided.

`manifest.mjs` exports every required journey, language, theme, device and recovery combination. Call `summarize(records)` with external observations to obtain exact pass, fail, skip and remaining identifiers. Missing observations remain owed; skips require a reason. Fixture results cannot count as connected passes. Keep observations, screenshots and execution records outside the repository. References must be opaque private record identifiers, never private evidence or credentials.

After separate release clearance, the connected run must replace examples with authoritative operations from O07, O08, T02, S11, A07 and BASE-ADOPT. Verify serialized auction admission, Pricing v3 validation/retention/commit and Orders v3 durable payment notices against the published freezes. Missing interfaces remain a connected prerequisite; these local operation names are development lookup keys, not invented endpoint claims. Repeat stale, denied, timeout and duplicate cases after each replacement.

For every matrix row, verify the actual page and current actor/business/assignment bindings. Positive journeys must reach their real persisted outcomes. Negative journeys must prove no unauthorized write, charge, release or private read. Lost-response and restart checks reconcile the same operation against durable receipts; offline attempts never queue a financial command. Fail one upstream and keep unrelated slots usable. Change identity/access and confirm private views and retained answers are purged, including late responses.

The separate browser run must measure `window.innerWidth === 390` and `window.innerHeight === 844`, screenshot both languages/themes and desktop, and inspect overflow, safe areas, 44px targets, 16px coarse inputs, keyboard focus/restoration, 200% zoom and reduced motion. Test the same mounted form across language changes with password, private file, options, query, filters, step and operation reference retained only in memory. Inspect cookies, storage and offline caches for private bytes; logout must clear private state. Physical-device observations require an actual phone before any complete-phone claim.

Use missing values, mixed Arabic/Latin text, emoji and 0/1/large totals; traverse all 1,000 records through real pagination against server totals. Verify dollar input/display preserves exact integer cents. Exercise authoritative UTC boundaries just before, equal and after, retained economics separately from execution permission, and Beirut civil appointments including missing/repeated civil times.

For each actual route record its data/read key, readiness before press, intent warming, retained answers, content during refresh, first-load placeholders and single arrival behavior. Measure the first frame and page size rather than infer a pass from source. Canonical shell, fields, surfaces and motion remain owned by their existing modules. This directory creates no alternative runtime composition.

Connected positive/negative/recovery runs, database durability, real browser geometry, screenshots, keyboard behavior, storage inspection, page-size/first-frame measurements and physical-phone feel remain separate required proofs. No production build, full suite, connected stack or browser run is part of this module command.

## Connected phone command

Place a trusted `e08-context.mjs` in the private run directory. Its default
export is a function `createContext({runDir, origin})` that returns or resolves
to the live context described below. Supply callbacks for the current browser
identity and the required suite controls alongside the provisioned actors and
resources. Keep sign-in inputs outside the repository. The command loads this
module and prepares and validates all 640 bindings in memory before opening a
browser. A missing module or invalid context causes a prerequisite failure
before a scenario report is written.

From the repository root, with the native stack already running, run:

```sh
node tests/lanes/L25/E08/runner.mjs --run-dir "$RUN"
```

Select the installed browser executable through `BT_NATIVE_BROWSER`. The command
starts an isolated sandboxed browser, never starts services, downloads software,
or deploys anything. Only `http://127.0.0.1:3000` is accepted. Page requests to
other origins are blocked; nonlocal traffic also goes through a closed local
proxy. The existing gateway reaches the nine native services and approved local
payment, email and SMS simulators. Runtime settings in `RUN/native-v1.json` remain
with the stack; this command does not read or print those secrets.

The command writes `RUN/scenarios/e08/summary.json`, with one passed or failed
state per required emulated phone scenario, operation identifiers, measured
seconds, source revision and records accepted by `summarize()`. Exit zero requires
all 640 connected emulated cases to pass. Missing browser capabilities,
assertions, durable observations or cleanup during execution produce named
failures and a nonzero exit.
Desktop and physical-phone observations remain separate required records;
`summary.complete` from the full manifest remains false until those are supplied.
No emulated run supplies physical evidence.

The shared native page implementation and its published interface are absent
from this input. `page.mjs` supplies the fallback pipe transport. It uses the
installed executable with touch enabled and measures 390 by 844. The fallback
has a narrow page interface: `reset`, `mark`, `step`, `visible`, `metrics`,
`receipt` and `close`. Receipt observations come from browser network events,
never from recipe return values. Calls and whole cases have deadlines. A timed
out session is closed and the next bound case opens a fresh session after
any armed fault has been restored. A cell that times out before arming closes
without waiting for pending observations. A browser pipe reset records a failed
cell and the next bound case opens a fresh session. Each cell starts at the default page
scale with its assigned color scheme and reduced motion disabled. Armed faults have a separate
12-second cleanup deadline. A failed restoration prevents later cells from
executing.

### Live preparation contract

The stage imports `prepareBindings({runDir, origin, context})` from `runner.mjs`
and passes its returned `{cases}` directly to `run({runDir, sourceRevision,
bindings, browserPath, origin})`. Preparation performs no connection and writes
no file. The origin must be `http://127.0.0.1:3000`. Bindings containing callbacks
stay in memory and cannot be round-tripped through JSON.

Preparation builds the sign-in, journey action, producer lookup and ordered
scenario phases for each manifest row. Supply the following live context.

- `actors[alias]` contains `id`, `email` and `password` for a provisioned actor.
- `resourceFor(row)` may allocate an independent resource asynchronously for
  each cell. Alternatively use `resources[row.journey]` when the resource can
  safely be reused. Each resource names its `actor` alias and local `route`
  without the language prefix. Include the current slot or query binding in
  the route. For organization-owned listings, include `organization_id` in
  the mounted route query. The create, collection and detail requests carry
  this scope through interruption, replay and privacy checks. Reconciliation
  compares the saved listing facts, including the USD price in minor units,
  with the fresh read. Supply `status`
  if the write has a nondefault success status. For lost-response and restart
  cases, the runner checks the replay and fresh typed read before opening the
  recovered listing detail in the original language and organization scope.
  Other journeys can supply a local `recoveryRoute` without the language prefix
  when their success assertions belong on a freshly mounted surface.
  Explicit recipes can supply `recoveryPath` with the language prefix.
  Both accept `{{resource_id}}` and `{{operation_id}}` from the verified
  replay. The runner checks the visible success assertions on the recovered
  surface.
- `ui[language][phase]` describes the visible expectation for a mounted
  surface. A resource may specialize entries using `resource.ui[language]`.
  Use `positive` for the base outcome. Each entry has nonempty `assertions`
  with CSS `selector` and visible `text`. Click phases use `selector`.
  Use ordered `setup` steps (navigate, click, fill, select or upload) before
  the phase action. For phone logout, add
  a click on the navigation drawer trigger in `logout.setup` and set
  `logout.selector` to the Sign out button inside the drawer.
  The switch-account phase also requires a distinct `targetActor`. Keyboard
  uses `focusSelector` for the opener and `dialogSelector` for the dialog.
  The runner presses Tab until the opener receives focus, presses Enter and
  checks focus inside the visible dialog, then presses Escape and checks that
  the dialog closed and focus returned to the same opener element. Explicit
  keyboard recipes give Tab, Enter and Escape in that order before the lookup.
  Speed uses `maxFirstFrameMs` and `maxBytes`, and purge uses
  `privateSelectors` and `storageKeys`. Use `privateQueryKeys` for URL parameters
  that must disappear during purge. The runner also checks any query keys
  declared for language retention. Language may specify a local
  `privateRoute` and declares `retention` with these keys: `file`, `password`,
  `options`, `filters`, `step`, `operationReference` and `query`. The file is
  a required selector. Give selectors for the password, active step and
  operation reference, lists of selectors for options and filters, and a
  nonempty list of required query parameter names. Populate every declared
  field before switching languages. The declared filters must contain an
  active value before the switch and retain the same selection afterward.
  The step and operation reference can use
  a populated control or a mounted element with `data-step` or
  `data-operation-id`, respectively. The operation reference can also be read
  from its displayed `bdi` element. The runner compares the full query.
  The resource supplies the existing private `file` outside the repository.
  Set `restoreSelector` on the language phase if returning to the original
  locale uses a different control from the opposite language's switch.
  To cover fields on different mounted pages, use `language.surfaces` in
  place of the single retention declaration. Each ordered surface supplies a
  local `route` without the language prefix, a subset of the retention fields,
  and `populate` steps for its controls. A password entry can be a selector or
  a list, such as the signed-in account form's current and new password inputs.
  Put the file in a separate surface and provide its path as `surface.file` or
  `resource.file`. For the consent evidence field, select Agree in the
  surface's populate steps before upload. Across all surfaces every retention
  field is required. Each surface may specify `selector`, `restoreSelector`,
  and localized alternate-language `assertions`. The switch selectors default
  to the language phase's selectors. The main language phase assertions run
  on the last surface in the alternate locale. Each surface returns to the
  initial locale and must still have its populated controls when logout begins.
  The runner checks anonymous access denial and purges that surface's controls,
  query keys and storage before opening another surface. After each earlier
  logout it signs in again as the original actor. Language retention requires
  the live binding contract. Explicit single-surface recipes must use a restore
  click, a `wait-language` step for the original locale, and a `fault` step named
  `logout`, in that order. The runner compares a fresh snapshot with the
  original populated state before invoking logout. Purge steps may then
  request lookups. Explicit multi-surface recipes
  provide these sign-in steps in `language.reauthenticate`. The purge phase
  starts with the logout control and may follow it with lookup steps.
  The runner waits for the server-rendered manifest link to match each selected
  locale before sampling or logging out.
- `identity({page,row,since})` observes current Identity in the running
  browser and returns `{actorId,signedIn}` after the indicated request mark.
  The private route opens only after this observation identifies the expected
  signed-in actor. Navigation and reload wait for the destination document.
  Tracking and restart lookups wait for the expected identity before dispatch.
- `lookup({page,row,path})` triggers the resolved same-origin GET using the
  current browser identity. The page exposes `lookup(path, authorization)`
  for the current session authorization or an anonymous read. The return
  value supplies no proof. Only the subsequent observed network response counts.
  An explicit tracking recipe can use a `lookup` step with a concrete
  `path` for its first read as well as its reconciliation read. Typed
  observations match the full request path and query, including an empty query.
  Exact replay and typed reads reject redirected responses.
- `control({step,page,row,operationId,signal,command})` exercises the named scenario action
  against the live resource, including retries, account changes, deadline
  controls and upstream interruption or restoration. Recovery after restart,
  lost response or timeout receives the intercepted `command` with `path`,
  `method`, `headers` and the original request body text in `body`. A tracking
  GET has an undefined body. Headers contain the captured content type,
  idempotency key, `If-Match` and content checksum when present. Call
  `await page.command(command, authorization)` with the current session's
  Authorization header value when required. The request uses the browser's
  current same-origin cookies and rejects redirects. The runner measures the
  resulting network response. Replay the original body verbatim to preserve
  generated values such as the appointment ID and the exact body digest.
  The observed mutation replay must preserve the presence and value of each
  captured header.
  Retain these values only in memory for the cell. Fault interception matches
  the prepared path and query before arming, including the absence of a query.
  When the cell deadline
  aborts `signal`, settle any pending control work promptly. Restoration
  can run while a browser command is still waiting for its response. For upstream
  isolation, both phases require their matching control step and a control callback.
  The runner registers recovery before invoking isolation. It calls recovery
  once with the same operation ID and a separate cleanup signal, even if
  isolation partly succeeds or a subsequent assertion or lookup fails.
  After confirming that the isolated dependency is available again, recovery
  must return `{available: true, operationId}` with the same operation ID it
  received. Reject if restoration fails. A missing or mismatched acknowledgement
  blocks later cells, even when the guard lookup succeeds.
  Start the fresh typed recovery GET after the restoration acknowledgement.
  Denied, stale, timeout
  and restart use the native lifecycle socket under the run directory. For
  denied, stale and timeout, the base outcome is the guard. The first fault
  call receives `guard` and `step.path`. Submit a separate command through the
  browser. The runner pauses it before delivery, arms the socket with the
  captured key and checks the response by the intercepted network request ID.
  If the phase fails while arming is pending, the runner cancels the paused
  request before restoring the fault. It still requests producer restoration
  if releasing the browser request fails.
  A bid denial can
  return HTTP 200 with the published denied DTO for the captured key and
  auction. The receipt must contain exactly the published fields:
  operation ID, auction ID, revision, status and code. Other denials must
  match a published producer error envelope. The intercepted denial's request
  ID header must omit private references from the guard and the fault command.
  The suite observes the denial at the intended access boundary and checks
  for zero mutations. Set the phase
  `commandPath` when the command uses a different endpoint from the base
  operation. Tracking requires the distinct order timeline path.
  Set tracking's `stale.faultSource` to the source targeted by the live fault.
  The control receives it as `step.faultSource`. For `payments`, `inspection`,
  `custody`, `progress` or `settlement`, the response must be a valid USD
  timeline for that order with that source's milestone unavailable and no
  financial entries from that source. For `orders`, the response must be
  HTTP 503 with the published public error envelope and code `unavailable`.
  For stale cases, the suite must measure the stale outcome, state and zero
  mutations for the captured fault operation. For another
  resource on a mutation journey, provide its `commandResourceId`. For service
  appointments the intercepted command's `appointment_id` supplies the
  resource, and any supplied `commandResourceId` must agree with it.
  Give these phases and timeout recovery a distinct lookup `path` and its
  expected `status`. The path may use `{{fault_operation_id}}` and
  `{{fault_resource_id}}` for the captured operation and its resource.
  For payment stale, submit a fresh-key POST to the checkout order's
  `payment-method` endpoint with a valid `route` and a stale integer
  `expected_revision`. The runner checks the route against the published
  `method_deadlines` in the guard checkout response. The fault resource is the order. To target another
  order, set both `commandPath` and `commandResourceId`. The runner requires
  the published HTTP 200 stale denial and checks that the original checkout
  is unchanged after restoration.
  For payment timeout, set `timeout.commandPath` to the concrete simulate
  endpoint for an attempt on a separate order. Set `recover.path` to that
  order's checkout URL. The retry and checkout must report the same
  confirmed attempt for the fault order under the original buyer. Checkout
  must report a paid-held order and matching USD financial readiness with the
  full confirmed total held, zero reserved, and no movement. The
  original order's checkout remains the independent guard. Arm the payment
  timeout before the simulation command can persist an idempotency result.
  The intercepted request must return HTTP 503 with the published unavailable
  envelope, and `observe` must measure `mutation_count: 0` for the captured
  key before restoration. A persisted pending or held result would replay that
  same outcome. Other timeouts require a published pending or unavailable
  response before recovery can run. The suite's observed timeout state must
  match the intercepted response. Bid `pending` and dispute `hold_pending`
  are measured as `pending`. The dispute response must identify the original
  signed-in actor. The listing producer's `identity_unavailable`
  response is measured as `unavailable`.
  On timeout recovery the runner restores the control, passes the captured key
  to the retry and checks that the method, path, body and `If-Match` are unchanged. The
  retry must return the journey's successful DTO. The recovery lookup must
  return a successful HTTP status and the published read DTO for that same resource, actor and revision,
  including the operation key wherever the DTO exposes it. A separate fresh
  guard read after restoration must match the original guard. Tracking allows
  its `as_of` observation timestamp to change. Checkout allows its
  `server_time` observation timestamp to change. Each guard compares every
  other field. Consent compares every field of the original record in the
  current buyer list, following pagination if the new consent moves it.
  For listing creation, new customization drafts and new consents, use an
  operation-scoped timeout lookup. Leave its observed `resource_id` unset
  until the successful retry assigns the ID. The prepared recovery paths use
  `{{fault_resource_id}}` for listing and draft detail and
  `{{fault_operation_id}}` for the consent operation receipt. A restored draft
  update or consent withdrawal still targets a known resource. For a withdrawal,
  recovery reads the operation receipt using the captured key. Both the retry
  and that read must report `withdrawal_pending` for the consent in the command
  URL, with the command's expected revision incremented by one and
  `effective_grant: false`. For a stale
  write, the intercepted response must carry the producer's published stale
  outcome before the suite checks the stale and zero-mutation observations.
  If the bid endpoint returns a generic conflict, a fresh private operation
  lookup must confirm the stale state for the intercepted bid.
  For restart, the first matching browser request pauses before delivery so
  the socket can arm using its actual operation key. The browser must observe a
  transport interruption on that dispatched request, and the socket must
  attest interruption of the same operation. Any HTTP response, including an
  unavailable response from the gateway, fails the interruption check. The
  public unavailable envelope is shared with completed producer responses.
  Connected restart proof requires the stack to expose the interruption at the
  browser boundary.
  After the restart acknowledgement, the runner requires
  a fresh successful typed GET at the restart phase's `restartPath` or
  `path`. It verifies the interrupted operation under the original actor before
  invoking `control` with the `recover` step. New listing and customization
  drafts default to the published collection for this read. Both collections
  follow `next_cursor` using `before` until the draft is correlated or the
  collection ends. Seller listing reads retain the original organization scope.
  Service appointment writes and reads must match the captured appointment ID,
  organization ID, subject ID, watch ID, purpose, civil time and duration. When the command selects an
  instant, the result must match it. Subsequent reads must preserve the
  resolved instant. The restart read uses the
  prepared organization-scoped detail URL. If the DTO omits
  the operation key, the `observe` binding must correlate the captured key to
  that GET, its resource, actor and revision using independent suite evidence.
  The restart phase runs its browser steps, visible assertions and fresh
  observation before replay. The prepared dispute journey reloads and submits
  the subject form with the original subject and organization to reopen the case.
  The recovery phase runs after replay and
  reconciliation. Use the retained command for the retry. The browser checks
  the retry method, path, key, `If-Match` and body digest. Both the retry result and subsequent typed lookup
  must match the durable binding from before replay. Tracking uses the order
  reference for the socket and retries only the interrupted GET.
  The runner restores the socket control on exit.
- Lost response pauses the first matching request and discards its reply at
  the browser network boundary. The phase runs its steps and visible assertions
  before replay. Set its `path` and `status` to a fresh authoritative GET under
  the original identity. A bid operation lookup can report `pending` and an
  opening dispute operation lookup can report `hold_pending`. The lookup
  must match the captured operation, subject and actor. When a successful write completes before
  its reply is discarded, use the normal typed lookup and set
  `pendingAssertion` to the localized browser recovery indicator (a CSS
  `selector` and visible `text`). It must show pending confirmation before
  replay. The discarded reply supplies `{{resource_id}}` and the revision to
  match. For a listing, the runner checks the mounted create form's localized
  error alert and reads the discarded draft's detail with `status: draft`
  before replaying the same create request. For tracking, use the same USD
  order timeline URL with HTTP 200 and a pending milestone or financial entry
  for the interrupted order. The pending lookup, replay and final read must
  match the discarded timeline's operation and revision. The default phase measures `response_lost` from
  the actual browser discard and derives the pending confirmation check from
  the lookup. Explicit recipes can require suite observations, which receive
  `interruption.discarded` for this phase. After these checks, `control`
  receives one `recover` step with the original path and key. The runner
  skips explicit `recover` steps in the lost-response phase and compares the
  replay method, path, key, `If-Match` and body digest. It then verifies the
  result against the discarded write when available and the final typed lookup.
  After reconciliation, the dispute journey reloads or opens its recovery
  route and loads the original subject and organization through the subject
  form before checking the visible recovered case.
- `observe({page,row,phase,key,receipt,operationId,since})` measures suite
  facts for the actual action. Return the measured scalar. When access changes
  or a distinct control endpoint replaces the usual typed lookup, the special
  key `binding` requires an independently measured object with `request_sequence`,
  `operation_id`, `resource_id` and `actor_id` for that GET. Include `revision`
  for a successful read of the original resource under the original identity.
  A denial at the original private URL is bound by the fresh request and
  the current identity.
  For denied, stale and timeout, the callback receives the fault key as
  `operationId` plus `guard`, `faultReceipt`, `commandPath`, `commandResourceId`
  and, after recovery, `retryReceipt`. For a denial, measure `allowed`,
  `state` and `mutation_count` at the captured command's access boundary.
  Bind the GET to the fault operation. An absence or denial has no revision
  to return.
  Missing observations fail the phase.

Customization saves bind the submitted draft content to the write result and
compare the saved fields with fresh reads. A bound configuration can supply
the brand and fill in selections. Reconciliation keeps draft content out of
the returned evidence.

Tracking validates each timeline read against the published timeline contract.
Reconciliation compares the order and watch, operation, revision, waiting
details, quote economics, financial entries and all milestones across reads.
The observation timestamp may advance. The lost-response check allows the
interrupted lookup to report entries as pending while still matching their
amounts and operation references. The replayed and final reads must match
the original timeline state.
Tracking recovery, duplicate reconciliation and reconnect require a fresh
successful USD timeline read and a mutation count of zero measured by
`observe`. These same phases require a mutation count of one measured by
`observe` for write journeys.
Duplicate delivery calls `control` with `step.name` set to `repeat` and the
original browser request in `command`. Use `page.command(command, authorization)`
to resend it under the same identity. The runner checks the fresh response
against the original binding, then observes the repeat and reconciliation
phases. Tracking repeats the original GET.
For write journeys, recovery, duplicate reconciliation and reconnect require
a fresh, successful lookup of the affected resource under the original actor.
The runner verifies the published read against the operation, resource and
revision established by the journey. If the phase names a separate endpoint for
suite observations, the runner also requests the journey's reconciliation URL.

| Journey | Live resource inputs in addition to the mounted route | Required write and fresh lookup |
| --- | --- | --- |
| Bid | auctionId, amount in dollars | Successful maximum submission and accepted operation |
| Sell | createSelector | Draft listing and listing detail |
| Customize | notes, draftId for a restored draft (with the matching `draft` query in the route) | Collection POST for a new draft or detail PATCH for a restored draft, followed by the saved draft detail |
| Service | organizationId, date, time | Requested visit and organization-scoped appointment with custody received, work authorized, and physical release allowed all false |
| Consent | file, route bound to the request and brand | Active consent and a unique row in the consent list |
| Pay | orderId, startSelector for a new attempt or attemptId for a pending one | Captured simulator command with `outcome: "confirmed"`, a successful paid response and a unique confirmed attempt in checkout with the full USD total held |
| Track | orderId | An explicit authenticated timeline lookup after sign-in and a separate fresh USD timeline reconciliation |
| Dispute | subjectId, optional organizationId, reason, file | Open case and the matching case inside dispute context |

For a new payment attempt, the prepared journey selects the exact-total
checkbox when checkout requires review and waits for Start to become enabled.
A pending attempt goes directly to confirmation.

The request header or published operation input supplies the mutation key.
Consent creation must preserve the submitted request ID, brand ID and request
revision in the write response and the fresh read. These fields stay in memory.
Every mapped actor and operation must be present. Dispute writes, fresh reads
and recovery receipts must carry the same organization as the intercepted
command. Individual disputes carry an explicit null organization.
A successful bid write must
report the accepted code. Bid operation lookups require the complete version 2
receipt and must match the submitted maximum's fee quote ID and expected
revision. Confirmed USD attempts must
match their checkout attempt on integer cents, currency, quote ID and quote
revision, including during recovery. The matched route must appear in checkout's
published method deadlines. The enclosing checkout order must match
the attempt's order ID, buyer, currency, total and quote ID. Its retained quote must match the
attempt's buyer as owner, quote ID, revision, currency and payable amount. Collection reads use the
resource observed in the write. Explicit recipes from `recipeFor(row)` or
`cases[row.id]` are accepted for compatibility; preparation applies the same
published outcome requirements to them.

For logout and switch-account, supply `lateResponse.steps` on the identity
transition phase. For language retention, supply it on `purged`. The last
surface in a multi-surface retention binding runs this check after restoring
the original locale and before logout. Use mounted UI interactions that
start a fresh GET to the resolved journey reconciliation URL from the
outgoing session. Keep the document mounted through the identity change.

Bid privacy uses the mounted form's own-maximum GET. For logout and
switch-account, reloading the bid route starts that read. The runner waits
for the response to be held before running the transition setup, including
opening the phone navigation drawer for logout. For language
retention, the runner first checks logout and purge with the retained
inputs still mounted. It then signs the same buyer in again and opens the
bid route for a separate held-read logout check. A supplied bid retention
recipe needs the sign-in steps followed by `wait-identity` and a navigation
to the bid route. The held maximum must match the auction, buyer and
submitted amount. The fresh access denial still targets the original
operation URL.

The browser holds the successful response at the network boundary and
checks its typed binding before changing identity. After confirming the new
identity and purge, the browser either confirms cancellation of that exact
held request during the transition or releases it and waits for receipt and
rendering. Both outcomes require another purge check and the subsequent
fresh denial. The document must stay mounted once the response is held.
These scenarios and keyboard focus require the live preparation contract.

Each non-offline phase needs a fresh GET after its start. Logout and
cross-account phases and their purge checks must also observe access denial
at the original private lookup under the changed session. The runner uses the
resolved reconciliation URL, with the published operation URL for consent.
When a phase points at that URL, the denial must have the phase's exact HTTP
status. The denial must
match a published public error body without private fields or values. For every
denial shape, a request ID header containing the original resource, operation
or actor reference fails. A separate phase endpoint must return a fresh
published public denial or a successful JSON object containing only the
phase's expected public scalar facts. Its request ID must also omit those
references. For consent, the owner's operation GET
must first match the original receipt. Under the new buyer, the original
operation GET must deny access and the paginated buyer list must exclude the
original consent. Each page must contain only the published list fields, and
each record must match the published consent projection. No page's request ID
header may contain a private reference from the outgoing session. Cross-account purge accepts the new HttpOnly refresh
cookie and checks it against the outgoing session. Every purge checks all local
and session storage entries. During an account switch, session storage may
contain only the access fingerprint issued to the replacement actor by a
browser-observed sign-in or refresh after the switch began. Logout and cross-account
purge also allow one optional host-only public `bt-locale` cookie at `/` with
`SameSite=Lax` and a value of `en` or `ar`. Offline observations
are deferred until reconnect. Both reads must start after reconnect begins.
The offline observation uses the first matching response and the reconnect
observation must use a later request, including when both use the same URL. Browser measurements establish focus, zoom,
motion preference, language change and purge. Language retention requires
at least one checked choice when the option selectors include radio buttons
or checkboxes, including controls that report their state through
`aria-checked`. It compares the options, active step, operation reference, query, populated
private fields and the metadata and content digest of selected files. The
same DOM controls must stay mounted, including on the return switch. While
the actor is signed in, the runner checks cookies, Web Storage, Cache Storage
and IndexedDB before switching, in the alternate locale and before logout.
It allows the session refresh cookie, the public locale cookie and the
session access fingerprint. Payment snapshots also allow the checkout draft
entry for the active fingerprint and bound order when its value is exactly
`null`. Changes to that entry during language retention still count as Web
Storage writes, and logout must remove it. A Web Storage write outside the
fingerprint allowance fails retention even if the write is cleared before the
next snapshot. After checking retention in the alternate locale, the runner switches back before
calling `control` with a `logout` step for the purge phase. It checks that the
restored locale still holds the original populated state before logout. It then
checks anonymous denial, session cookie removal, DOM and storage purge, and
final cell geometry. Each purge checks the mounted surface’s retention selectors
alongside the selectors declared by the purge phase. The runner expects one host-only public
`bt-locale` cookie at `/`, with `SameSite=Lax` and the manifest language
as its value. Values,
files and session headers stay in memory.

Every passing emulated case requires measured 390 by 844 touch geometry,
language, direction, theme, overflow, safe insets, 44px targets, 16px inputs and
a PNG screenshot. Screenshots and summaries are private files under
`RUN/scenarios/e08`, outside the repository. There are still 640 emulated cases;
desktop and physical-phone proof remain separately owed. Missing live context,
DTO lookups, fault controls or browser observations cannot produce a pass.

Connected tracking proof requires mounting the order timeline view in the
web application and registering its published GET at
`/api/web/v1/communications/v1/order-timeline/{order_id}` in the gateway.
Both prerequisites are outside this change.

Connected consent privacy and creation recovery evidence require the gateway to mount the
published `GET /v1/consents/operations/{operation_id}` as a buyer route.

Dispute reconciliation requires a successful browser-observed evidence upload
for the submitted subject, organization and operation. The command must carry
the evidence returned by that upload, and the fresh case lookup must contain
the same reference, checksum, size and media type for each item. Evidence
metadata stays out of the case summary.
Connected upload proof is deferred until the gateway forwards
`X-Content-SHA256` from the mounted form to the dispute producer. The producer
requires the checksum and rejects the upload before the form can send the command.

Focused checks without a service connection:

```sh
node --test tests/lanes/L25/E08/*.test.mjs
```
