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
all 640 connected emulated cases to pass; see the acceptance limits below. Missing bindings, browser capabilities,
assertions, durable observations or cleanup produce named failures and nonzero.
Desktop and physical-phone observations remain separate required records;
`summary.complete` from the full manifest remains false until those are supplied.
No emulated run supplies physical evidence.

The shared native page implementation and its published interface are absent
from this input. `page.mjs` supplies the fallback pipe transport. It uses the
installed executable with touch enabled and measures 390 by 844. The fallback
has a narrow page interface: `reset`, `mark`, `step`, `visible`, `metrics`,
`receipt` and `close`. Receipt observations come from browser network events,
never from recipe return values. Calls and whole cases have deadlines. A timed
out session is closed before another case can use it.

Provision `RUN/e08-journeys.json` alongside the running stack's sample actors.
It contains `{ "cases": { "<manifest id>": <recipe> } }`; ids are the exact
`journey/language/theme/390x844/scenario` identifiers in `manifest.mjs`. Each
recipe is specific to that scenario and published producer interface. This
external binding is required because E08's development operation names do not
identify real endpoints. Never use fixtures or seeded receipts as bindings.
Sample actors may supply sign-in inputs, but their actions and durable outcomes
must be created and observed during this run. Keep the binding file private and
outside the repository, particularly when it contains sign-in values.

Each recipe has these fields:

- `boundary`: `connected`.
- `steps`: actual UI sign-in, navigation and action steps. Supported actions are
  `navigate` with a local `path`, `click` with a CSS `selector`, `fill` with
  `selector` and `value`, `key` with a `key`, `reload`, `offline` with `enabled`,
  `media` with `reducedMotion`, and `zoom` with a numeric `value`.
- `assertions`: nonempty visible outcomes, each with `selector` and exact `text`
  fragment in the selected language. They must establish the particular scenario,
  including denial, private-state purge, recovery, geometry or access boundaries
  as applicable. A generic success heading is insufficient for negative cases.
- `reconcile`: UI steps causing a fresh authoritative receipt read after the
  outcome. A cached badge is insufficient. Offline recovery must reconnect first.
- `proof`: `path` and `reconcilePath` for observed same-origin JSON responses;
  `status` and `reconcileStatus` for their exact HTTP statuses; dotted JSON paths
  named `operation`, `actor`, `revision` and `signedIn`; and nonempty `expected`
  mapping dotted JSON paths to exact authoritative scenario outcomes. Both reads
  must match these outcomes and the same operation, actor and provider revision.
  The signed-in field must equal true. References containing fixture, synthetic
  or seeded labels cannot certify a pass.

Buy/payment uses the manifest's `pay` journey; bid, sell, customize and service
have their own journeys. Consent covers private state, and track/dispute cover
post-purchase and recovery. Every journey also requires all twenty scenarios,
including logout, cross-account, lost response, restart and offline. Provision
real fault controls and producer receipts for these cases; do not replace them
with expected values in a recipe. Missing provider bindings remain connected
proof owed, rather than passing a local substitute. The run records selected
references only, never response bodies, input values or browser error details.
Binding provenance and the scenario-specific assertions require review against
the published interfaces before connected acceptance.

Focused checks (no service or browser connection):

```sh
node --test tests/lanes/L25/E08/*.test.mjs
```

### Scenario phases and mutation correlation

All twenty scenarios execute. Positive cases use the base steps and receipt checks.
Other cases additionally require ordered `phases` as defined by `scenarioRules`
in `scenarios.mjs`. Missing bindings fail with `scenario-actions-missing` or
`scenario-observation-missing`; they never supply a passing record.

Each phase contains `name`, actual UI `steps`, nonempty visible `assertions`,
a local response `path`, exact HTTP `status`, and `fields` mapping the required
facts in `scenarios.mjs` to dotted paths in that producer response. Facts are
compared to fixed scenario requirements, never to recipe-provided expected values.
The offline phase checks its visible assertions locally without requesting a receipt.
After reconnecting, the reconnect steps must trigger both the deferred offline
receipt and the reconnect receipt. Both reads must start after the reconnect
phase begins; the deferred receipt must establish the offline facts, including
zero queued mutations. Other responses must start after their phase begins.
All responses must bypass cache and carry the current
operation reference and journey. Bind local fault-control interfaces for timeout,
lost response, upstream isolation and deadline boundaries; their observed effects
must appear in fresh producer responses. No external fault control is invoked.

Private-state phases additionally declare `privateSelectors` and `storageKeys`;
the browser verifies their absence in the document and local/session storage.
Keyboard phases declare `focusSelector` and verify actual focus after Tab.
Motion and zoom phases verify the browser media setting and visual viewport.
Speed phases declare positive `maxFirstFrameMs` and `maxBytes` limits and measure
navigation/resource transfer sizes and first contentful paint. Producer facts
also establish readiness, retained content and a single arrival. The other phases
check denial without mutation, account changes, recovery with one mutation,
duplicate reconciliation, strict deadline boundaries, numeric USD values,
complete pagination and mixed-language content.

Base recipes declare `journey` and `scenario` matching the manifest row. Their
steps include a fill whose entire value is `{{operation_id}}` and a submit action.
The runner supplies a new unpredictable reference and reuses it for all phases
and reconciliation. Interfaces without this input remain a missing binding.

The proof requires `requestOperation`, `journey` and `state` dotted paths. The
mutation request and fresh GET must carry the generated reference, manifest
journey, same actor and revision. The state defaults to `confirmed`; a negative
base action can explicitly require its authoritative state in `proof.expected`.
Responses and inputs remain in memory and are never written to the summary.
All connected verification and physical-phone evidence remain separate from the
focused stub-page checks.

Every passing emulated case now records measured `geometry` and a relative
`screenshot` path in its result. PNG files are written privately beneath
`RUN/scenarios/e08/screenshots/`; failure to capture or save one fails the case.
The browser measures horizontal overflow, visible control dimensions (at least
44 by 44 CSS pixels), coarse-pointer input font sizes (at least 16 CSS pixels),
and control/fixed-surface containment with emulated 24px top and bottom safe
insets. Missing measurement support fails closed. These emulated insets do not
replace physical-phone evidence.

Private-state inspection uses the browser cookie interface, including HttpOnly
cookies across every path for the stack host, and checks cache storage and indexed databases as well as the declared
private selectors and local/session storage keys. It conservatively requires no
same-origin cookies, no cache-storage entries and no indexed databases after
purge. Public retained stores therefore also fail; no recipe exemption can hide
private bytes in them. Missing storage inspection support fails the case. Store
contents and cookie values are never included in the result.

Phase receipts must retain the base action's provider revision and current actor.
A `switch-account` phase declares `targetActor`, the expected signed-in sample
actor identifier, which must differ from the base actor. Its fresh receipt must
identify that actor, and subsequent purge receipts must retain that binding.
All phases require the observed signed-in state; logout changes that state to
false for its receipt and subsequent purge receipts while retaining the operation,
actor and provider revision. Missing or mismatched bindings fail the case.
