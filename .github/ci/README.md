# Beirut Time CI

Three GitHub Actions workflows run on standard Ubuntu runners.
They need no secrets, read the repository only, and pin every action by its full commit.

## Light checks (every pull request)

`.github/workflows/light-checks.yml` runs on every pull request to `main`.
It is a fast signal for the piece being changed, not the full suite, and is never reported as one.

1. `plan` maps the changed paths to the light suites they reach (`changed.py`).
2. The reached suites run as independent jobs, so one red job never stops the others:
   - `service (<name>)`: one job per reached service, each with its own PostgreSQL;
   - `integration lanes`: the sprint-1 integration lane tests;
   - `web lint and types`: lint, type check and the money format test;
   - `web build`: the production web build, when the change reaches the web or a service;
   - `web tests (1/4)` to `(4/4)`: every web Vitest suite, split across four shards (see below).
3. `every reached test ran` (`verify.py light`) checks each reached test job's report and result; the web build writes no report, so only its result is checked.

A new push to the same pull request cancels the run still in progress.

### The changed-path map

`changed.py` compares the pull request's merge commit with the tip of `main`.
Each changed path takes the first rule that matches it:

| Paths | Reach |
| --- | --- |
| `.github/`, `packages/`, `contracts/`, `infra/foundation/`, `scripts/native-services.json`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`, `.dockerignore` | every light suite |
| `services/_template/`, `tests/foundation/`, `tests/lanes/L00/` | every service |
| `services/<name>/` | that service |
| `web/`, `tests/lanes/L04/`, `L07/`, `L08/`, `L09/`, `L11/` | the web jobs |
| `tests/integration/sprint-1/` | the integration lanes |
| `docs/`, `README.md`, `infra/compose/`, `compose.yaml`, `Makefile`, `.railway/` | no light suite; the full suite covers them |
| anything else | every light suite |

If the change cannot be read, every light suite runs.
An unknown path can only widen the check, never shrink it.
The plan job writes the reason for each path to its job summary.
To see what a change reaches locally: `python3 .github/ci/changed.py <path> ...`.

## Tests (the full suite)

`.github/workflows/tests.yml` runs the full suite on every pull request to `main`, on every push to `main`, and on demand from the Actions tab.

- A pull request tests its merge with `main`, so it shows what would land.
- A push to `main` tests the landed commit.
- A push to any other branch starts no run by itself; open its pull request, or start the run from the Actions tab.

Every matrix sets `fail-fast: false`.
`tested commit` comes first and names the commit under test; the other jobs start together after it, and only the stage parts and the native stack lifecycle also wait for the build:

| Job | What it runs |
| --- | --- |
| `service (<name>)` x 9 | that service's full pytest profile against its own PostgreSQL |
| `integration lanes` | the sprint-1 integration lane tests |
| `pinned tests` | batch group runs only: the Pricing migration on a fresh database, then every case `pinned-tests.json` names, each file alone under its own runner (see below) |
| `web lint and types` | lint, type check and the money format test |
| `tested commit` | the commit under test, written to its job summary |
| `web tests (n/4)` x 4 | this shard's share of the web Vitest suites |
| `web build` | the production web build, kept as the `web-build` artifact for three days |
| `images and container smoke` | every Compose image, built from the layers in the Actions cache, then `scripts/smoke.sh`; it reads the cache and never writes it |
| `image cache (n/4)` x 4 | this shard's share of the images, built only to write their layers to the Actions cache for later runs; shard 1 is the web image alone |
| `stage (native)` | the nine services and the web from the build, readiness of each |
| `stage (smokes)` | the HTTP smokes, the check that the running web server serves distinct pages and the exact client files the build emitted, and the connected walkthrough, with a scripted possession review that is not physical inspection (see below) |
| `stage (origin-proof)` | the origin proof, with its own production web build |
| `stage (proxy-proof)` | the proxy proof, with its own production web build |
| `stage (browser-desktop)` | the desktop browser matrix and its four locale and theme screenshots in headless Chrome, set up as a mouse user |
| `stage (browser-phone)` | the phone browser matrix and its four locale and theme screenshots |
| `stage (scenarios-e06)` | the E06 contract tests and preparation manifest |
| `stage (scenarios-e04)` | the E04 synthetic restore |
| `stage (scenarios-e09)` | the E09 rehearsal contract tests |
| `native stack lifecycle` | `scripts/native-stack.py` start, smoke, supervised shutdown and stop, on its own PostgreSQL 17 |
| `every required test ran` | `verify.py full` |

Each stage part starts its own stack from the build artifact on its own PostgreSQL, runs its own share of the stage's steps and stops the stack.
`required.json` lists the parts of each stage and the steps of each part; no step runs in two parts.
Nothing else passes between jobs, so rerunning only the failed jobs is always valid.
Two jobs stay whole on purpose: the container smoke needs every image in the same Docker engine, and the native stack lifecycle is one start-to-stop run of the same stack.
The container smoke stays short anyway: uploading the image layers is the slow part, and the four image cache jobs do it beside the smoke instead of before it.
A batch group run has 34 jobs, any other Tests run 33, and a Light checks run at most 18, each within the account's 40 jobs at a time.
Tests runs are grouped by pull request, and each push to `main` by itself:

- a new push to a pull request cancels its run still in progress;
- each push to `main` has a group of its own, so it neither waits nor is cancelled and every landed commit keeps its own result (a shared group would not do: it holds one running and one waiting run, and a newer arrival cancels the waiting one);
- a dispatch never cancels a running one: in each dispatch group one runs and one waits, and a newer dispatch replaces the waiting one.

### The pinned tests

`pinned-tests.json` names test files, the sha256 each must have, and every case in each file that must pass.
`pinned.py` runs each file in a fresh process and records every case it reports:

- `lane`: a file under `tests/lanes/`, run with `-c services/<service>/runtime/pyproject.toml -p bt_runtime.testing` from the repository root, so it loads under that service's runtime profile;
- `service`: a test file of a service, run from that service's runtime folder;
- `unittest`: a `unittest` file, with each case recorded by its full id;
- `vitest`: a web test file, run alone with the named Vitest config.

A file passes only when its sha256 matches and it reports exactly its pinned cases, each once, each passed.
To pin another set of cases, replace the whole file; the job and the check job read only that file.

### The web shards

`vitest.py` plans the shards the same way on every runner, from the tree alone.
A suite with up to 12 test files runs whole in one shard.
A larger suite is cut into parts with Vitest's own `--shard`, one part per shard, at most four.
The parts and whole suites are then packed onto the four shards so each gets about the same number of test files.
Each suite is also listed once, with `vitest list`, in the shard that runs its first part.
To see the plan locally: `python3 -c "import sys; sys.path.insert(0, '.github/ci'); import vitest; print(vitest.plan(4))"`.
Before its suites, each shard makes the navigation index with `node scripts/generate-nav.mjs` in `web/`: the index is generated, kept out of git, and read by some suites.

### The scripted possession review (not physical inspection)

`stage (smokes)` runs the connected walkthrough through `walkthrough.py`, every phase, unchanged but for one thing.
When publication stops because the private demo drafts wait for a possession review, the driver takes each draft through the walkthrough's own review steps (challenge, submit, assign, inspect, decide) and publishes again.
The inputs are scripted test inputs: the frozen test icon `web/public/icons/bt-192.png` as the photo, a fixed approved verdict, and the operator as reviewer with no credentials file.
This is not physical inspection.
Nobody looks at a watch, so a pass shows that the review routes work, not that anyone holds the watch; a real person's review stays unproven.
The step name, the driver and its log lines (`N05-SCRIPTED-REVIEW ...`, ending with a summary) all say so.

The inputs come from `scripted-review/n05-scripted-actor.py`, over the file protocol in `scripted-review/listing_coordinator.py`.
`walkthrough.py` pins the actor's sha256 and refuses a changed copy, so any change to it is reviewed again.
The review is test only: it runs on the job's own disposable stack, in no product or deploy path, and uses no secrets.
It is bounded to four publication attempts, fifteen review calls and 300 seconds.
A tree whose publication passes without a review runs unchanged, with nothing scripted, and any other publication failure fails as before.

### When a stage part fails

- The smokes part prints the walkthrough's publication child records, their six known fields only; any other field is named without its value.
- A browser part gives the browser its own temporary folder; when its step fails, it prints the names left in that folder and the Chrome processes still running.
- When a browser check fails and closing its browser session fails too, `browser.mjs` reports both errors.

## Gallery and browser specs (pull requests that ask for them)

`.github/workflows/gallery.yml` runs on pull requests to `main` whose body holds a `screenshot-routes` or `browser-specs` block, and on no other pull request.
It shoots the routes and runs the browser specs the pull request body lists, so a reviewer gets the pictures and measurements without a local run.
Its result is a gallery and the listed specs, not the full suite; that stays with Tests.

The body may hold two fenced blocks, each at most once and each optional:

````text
```screenshot-routes
# Optional comment lines.
/watches
prices-filled /s3c-proof/prices?state=filled
```

```browser-specs
web/tests/browser/a11y/axe.spec.ts
web/tests/browser/perf/page-weight.spec.ts
```
````

In `screenshot-routes`:

- Each line is a site path without its language prefix, or a short name and then the path.
- A name is lowercase letters, digits and single hyphens, at most 48 characters; without one, it is made from the path.
- A path starts with one `/`, holds no `#` or space, no `.` or `..` segment and no language prefix, and is at most 300 characters.
- At most 40 routes, each named and listed once.

In `browser-specs`:

- Each line is one Playwright file under `web/tests/browser/`, ending in `.spec.ts` or `.visual.ts`, that exists in the tested commit.
- The tested commit must carry the web's Playwright suite: `web/playwright.config.ts` with the `desktop-chromium` and `phone-chromium` projects, and `@playwright/test` in `web/package.json`.
- At most 40 specs, each listed once.

A block that breaks a rule fails `plan` with its line named.
Without either block, `plan` succeeds in seconds and nothing else runs.

1. `plan` (`gallery_plan.py`) reads the blocks and plans the run: every route at desktop 1440x900 and phone 390x844 at pixel ratio 3, in every language of `packages/i18n/src/index.ts` and every theme of `web/lib/theme.ts`, and every spec at the same two sizes.
2. `gallery and specs` makes the production web build and starts the same stack as the browser stages (`stack.py`, on its PostgreSQL); `gallery.py` then runs `gallery.mjs` for the routes and `browser_specs.mjs` for the specs on that one stack, and writes `index.json`.
3. The artifact `gallery-pr<number>` keeps the pictures, the spec results and `index.json` for 3 days.
   When a step before the shots fails, most often the production build, `index.json` is still there with `ok: false` and says so.

### The shots

Each shot opens its own browser context in headless Chrome (a throwaway profile, `--use-mock-keychain`, `--password-store=basic`), four shots at a time.
Desktop shots are a mouse user (a fine pointer and hover, which a hosted machine has to be told); phone shots are a touch screen.
It sets the language and theme cookies, waits for the network to go quiet and the fonts to load, and holds every animation still.
A page taller than the screen is shot as up to eight frames down its scrolling box.
Pictures are named `<route>--<size>-<language>-<theme>-f<frame>.png`; `index.json` lists every shot with its address, result, problems and frames (file, bytes, sha256).

A shot fails, with its route named in the job summary and the log, when:

- the page did not load, the server answered 400 or more, or it landed on another address (the home route `/` may also land on that language's `/watches`, the front of the site);
- the app shell did not render, the main content is empty, or every pixel of the first frame is the same colour;
- it shows the error or not-found screen;
- its language, direction, theme, width, pixel ratio or pointer is not the one asked for, or its text is in the wrong script;
- a frame fails the screenshot check `browser.mjs` uses (`validateScreenshot`).
- the page logged an error while it loaded: an uncaught error, a `console.error`, or a browser error line such as a request the server refused (`Failed to load resource`); a guest page logs none.

A failed shot keeps its frames, so the gallery shows what went wrong.

### The specs

The specs are the web's own Playwright files, run by `web/playwright.config.ts` with its `desktop-chromium` (1440x900) and `phone-chromium` (390x844 at pixel ratio 3) projects; its WebKit and reduced-motion projects do not run here.
The config reuses the app already listening on `localhost:3000`, so the specs see the stack the gallery shot, never a second one.
The job installs Playwright's Chromium (cached by the lockfile) only when the plan has specs.

The run fails, naming each in the job summary and as an annotation, for:

- every failing test, with its spec, size, test title and first error line;
- a listed spec that ran no test, a spec that ran without being listed, or a report Playwright never wrote;
- a picture under `test-results` that fails `validateScreenshot` at its own width and height.

Everything Playwright wrote (results, traces, the HTML report and the pictures, such as `test-results/shots/<project>/<name>.png`) goes into the artifact under `specs/`.
`index.json` lists, under `specs`, every test (spec, size, title, status, seconds, error, attachments) and every picture (file, bytes, sha256, width, height, size, the tests it belongs to, result).

### Reruns

The job fails when any shot or spec test failed.
A new push, or an edit that changes either block, cancels the run still going; a title edit or an edit that leaves both blocks as they were starts nothing.

## Frontend gate (after a push to main, and on demand)

`.github/workflows/frontend-gate.yml` runs after every push to `main`, and on demand from the Actions page.
It does not run on pull requests, so it never holds machines that pull requests are waiting for.

| Job | What it does |
|---|---|
| `lint, types and rules` | Lint, type check, money format test, interface rules and page contract, design rule tests, script tests and the production dependency audit |
| `web build` | One production build that every browser machine reuses |
| `browser specs` | Six Chromium and two WebKit machines, each starting the services and the built web |
| `frontend gate` | The verdict |

`.github/ci/browser_shard.py` lists every test of an engine's browser projects and splits the spec files between that engine's machines by test count, the same way on every machine.
The verdict fails unless every machine reported, each spec file was on exactly one machine of its engine, each listed test was reached exactly once and every job passed.
A test that its own spec marks as skipped is counted as skipped, not as run, in the summaries, and does not fail the verdict.
A new browser project has to be added to `ENGINES` in that script, or the run stops and names it.

A push runs four browser machines at a time, and a run started by hand runs all eight.
Traces and pictures of failed specs are kept for three days as `gate-failures-<engine>-<machine>`.

## Testing one pull request on demand

Light checks and Tests take an optional pull request number when started from the Actions tab (or `gh workflow run <workflow> -f pr=<number>`).
The run then tests that pull request's code:

- its merge commit with `main` (`refs/pull/<number>/merge`) when GitHub has one;
- otherwise its head commit (`refs/pull/<number>/head`).

The tests always use the CI files of the workflow's own commit, so a pull request that predates them can still be tested.
Light checks plans from the changed paths when it found the merge commit, and runs every light suite when it tested the head commit.
Each pull request number has its own concurrency group, so runs for different pull requests go side by side and never cancel each other.
A dispatch never shares a group with the pull request's own runs.
Without a number, Light checks runs every light suite and Tests runs the full suite on the chosen branch.

## The pass rule

A job passes only when its own runner exits 0, every required test in it runs, and nothing required is skipped or pending.
Each test job writes a one-line report and publishes it as the `report-<suite>` artifact, kept for three days.
The last job of each workflow reads those reports and `required.json` and fails if:

- a required job did not succeed, or a job the plan did not reach ran and failed;
- a report is missing or not ok;
- a service or the lanes collected a different set of tests than passed, or fewer than their files declare;
- the web shards did not list every web suite of the tree exactly once, did not run every part of every suite exactly once, or the tests they ran differ from the listed tests in count or identity;
- a web test was skipped, pending, todo or failed, unless it is a known gap pinned in `required.json`;
- a pinned gap was not reported skipped exactly once: it passed, went missing, was renamed or was reported twice;
- a file in `pinned-tests.json` has a different sha256, or did not report exactly its pinned cases, each once and passed;
- a stage part did not report exactly its pinned steps, a step ran in two parts, or the two browser parts did not run every pinned browser check exactly once;
- `required.json` names different services from `scripts/native-services.json`.

The image cache jobs are outside the pass rule: they test nothing, the check job does not wait for them, and a failed one shows red on its own.

### Known gaps

Two web tests always skip on a runner, and `required.json` pins each by suite, file and full title:

| Test | Why it skips |
| --- | --- |
| `web/features/counteroffers/subject-switch.test.tsx` > clears the mounted form on subject switch and ignores the old completion | it needs the optional test package `react-test-renderer`, which is not installed |
| `web/features/proxy-bid/pricing-connected.test.ts` > connected non-binding fee preview > persists the exact sample preview/review privately and grants no reservation authority | the opt-in connected pricing test, which runs only with `BT_L06_CONNECTED_PRICING=1` |

A pinned gap is never counted as run or passed.
The check job lists each as `NOT PASSED` in its output and job summary.
Remove the entry from `required.json` when its test is fixed to run, or the run turns red.

### What the hosted run does not cover

The hosted run is not the server run: it uses Node 22.21.1, a job-local database and its own time limits, so it is never reported as identical to it.
These parts of the server proof are not ported and stay there:

- the exact wire assertion census and journal reconciliation of the connected walkthrough (N05) and of the origin and proxy proofs (N07), which the hosted run checks only through each proof's own exit code;
- the native transport and preparation validation of E06 beyond its contract tests and manifest, and the input checks of E04 beyond its synthetic restore;
- the provider-backed parts of the scenarios, and N02, N04, N06, N08 native, N09 and N10, which stay deferred exactly as on the server.

### Comparing two runs of the same tree

The check job prints, per suite, the counts and the sha256 of its sorted test identities (`ids`), then the tested commit, its tree, and its tree without `.github`.
Two commits that differ only in `.github` share the tree without `.github`, so their runs can be compared suite by suite.

## Running a helper

Each helper's usage is at the top of its file.

| Helper | Needs |
| --- | --- |
| `services.py <service> <report>` | `db-init.sh` on PostgreSQL 17 at 127.0.0.1:54329 and the `python-env` action |
| `lanes.py <report>` | the `python-env` action |
| `web-checks.sh <report>` and `vitest.py <shard> <total> <report>` | the `node-env` action |
| `stage.py <part> <report>` | both environments, the database and a production build in `web/.next` |
| `pinned.py <report>` | both environments, `db-init.sh` on PostgreSQL 17 at 127.0.0.1:54329 and `node scripts/generate-nav.mjs` run in `web` |
| `n01.py <report>` | both environments, the build, PostgreSQL 17 in `/usr/lib/postgresql/17/bin`, port 54329 free and `sudo` |
| `images.py build` then `images.py smoke <report>`, and `images.py cache <shard> <count>` | Docker with Buildx; `build` and `cache` also need the Actions cache settings, so the workflow starts them from `actions/github-script` |
| `walkthrough.py <run-dir> <origin>` | the stack `stage.py smokes` starts, with its run folder |
| `verify.py <full or light> <needs.json> <reports>` | the reports and the workflow's `needs` |
| `gallery_plan.py <plan.json>` | the pull request body in `BODY`; Python 3 only |
| `gallery.py <plan.json> <gallery-dir>` | both environments, the database, a production build in `web/.next`, Chrome, and Playwright's Chromium when the plan has specs |
