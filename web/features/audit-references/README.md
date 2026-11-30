# Audit references

The private `/operations/audit` view renders inside the canonical root shell, whose shared read scope covers every route.
The view uses the canonical page, field, select, toggle, fold, facts, badge, dialog, state and placeholder components.
An operator sees the shared operations tab row above it.
Locale changes leave form and query state mounted.
Only an access fingerprint change replaces the form.

## What the reader chooses and sees

The form asks for a business, a period and an outcome.
The periods are the last 24 hours, 7 days or 30 days up to the press of Show history, or two Beirut dates with both days included.
A date range holds at most 30 days, which stays inside the owners' 31 day limit when the clocks go back.
The dates become the UTC range the owners read, from the start of the first Beirut day to the start of the day after the last.
The person, record and search references sit under one fold.
The search reference is filled in on the first search and stays visible and editable for recovery after restart; unsent inputs stay in memory.
A row shows the reason, the outcome and the Beirut time, with a Details button.
References appear only in the fold and in the change details.

## Who reads and which business

The page applies the same reader rule as every owner: an operator holding `audit.references.read` at platform level reads any business, and an operator holding it in a grant for a business it belongs to reads that business, the selected one when a business is selected.
A platform reader chooses the business by its public name from the Identity business directory, read 25 a page and four pages at a time until the last page, once per opening.
While the directory is read the choice waits with its own message; when it cannot be read the choice says so and offers a retry, and no query is sent without a business.
A reader granted one business sees that business fixed, by its public name when the directory gives one and otherwise as a name that is not available; a reader granted several chooses among them the same way, with unnamed ones told apart by number.
Anyone else sees that the account has no audit access and no form; an operator also gets a way to the operations desk.
The business always comes from current identity or the directory, never from a translated label.

The shared page read keys are `audit-references.v1` plus access fingerprint, source and complete query, and `audit-operation.v1` plus access fingerprint, source, organization, exact operation and revision. Reads use the root provider, a zero freshness window and open-only warming. There is no background polling or automatic retry. Answers are held only by the shared access-partitioned memory cache; each opening rechecks the owner. Failed reads suppress held private answers. Each source pages independently with its own source revision and server total.

The six speed methods follow the shared boundary: ready-before-press route preparation belongs to the root page registry; data-on-intent uses the same read definition; answers between visits use shared memory; refresh retains current content until a failure; placeholders belong only to the first answer; one shared arrival fade covers the answer. No feature creates a provider, shell or timing recipe. Registration and per-page size measurement belong to the runtime composition owner. If the shared read scope is absent, the owned read boundary preserves the form and shows unavailable recovery without mounting another provider. The first frame uses the root theme/font/session order and an honest session or read placeholder, never invented records.

Source dates are UTC. Display uses Asia/Beirut and explicit locale digit systems. This view creates no civil appointments, commercial amounts, uploads or execution permissions. Reason references open an owner-mediated operation lookup, with no raw evidence route. Changing language triggers no submission.

## Feature declaration

`delivery-contract.json` declares the route, page, feature view, content locator and private read policy using the page-table fields.
The view composes the shared `PageFrame`, `PageHeader` and `usePageRead` boundaries.
Every read is `open-only`.

The web gateway forwards `GET /v1/audit-references` and `GET /v1/audit-references/operations/:id` to Communications for operators only, with a 3.7 second deadline: two Identity checks at 0.8 seconds, one 0.9 second owner wait and the local work window.
The business directory is the public Identity `GET /v2/businesses` entry.

A missing shared read scope preserves the form and shows unavailable recovery without mounting another provider or offering an ineffective retry.
Owner failures offer the same-reference retry.
The scope tests exercise the real shared read and arrival components; server rendering does not execute a query or prove owner access.

Connected permission, navigation, page size, first-frame and browser geometry proofs remain owed.
