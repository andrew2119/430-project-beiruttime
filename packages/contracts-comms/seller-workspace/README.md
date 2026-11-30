# Seller workspace v2

GET `/v2/seller/workspace` composes five independent summaries. Query parameters
are `organization_id` (optional UUID), `tab` (draft/live/sold/withdrawn), `limit`
(1–50, default 20), and one UUID cursor per section (`listings_cursor`,
`bids_cursor`, `offers_cursor`, `questions_cursor`, `sales_cursor`). Unknown
parameters are rejected. Responses are private, no-store.

Operation lookup: catalog owns GET `/internal/v2/seller-summary/listings`;
auction owns GET `/internal/v2/seller-summary/bids`; orders owns GET
`/internal/v2/seller-summary/sales`; communications owns GET
`/internal/v2/seller-summary/offers` and `/internal/v2/seller-summary/questions`.
These additive summary interfaces require producer integration before connected
acceptance. Every call carries the original bearer, request reference, actor,
selected organization, tab, limit and its independent cursor. Calls are bounded;
there are no automatic retries. Missing, malformed or mismatched source facts
make only that section unavailable. A source 401/403 denies the whole read and
exposes no records or counts. Totals must be computed by each owner after scope
and tab filtering, never from a loaded slice.

`schema.json` is the closed source response contract. UTC timestamps must use
zero offset. A pending row carries its exact operation reference and review time.
The workspace never changes or settles that operation. Ready listing rows link to the
owning listing screen with expected revision; unsupported destinations are
explicitly unavailable.
The destination must recheck current permission and revision before a command.
Pending/held rows have no inferred executable action. A sold listing and every
sales-history row require actual released status; allocation is not history.
No balances, payout permission, private evidence or maximum bids are projected.

Writes remain with source owners, including atomic receipts, stable retries and
restart recovery. This projection acknowledges no mutation and owns no journal.
A projection cannot charge, receive, approve or release. Currency is USD with
bounded integer cents; no legacy currency is reinterpreted.

## Record actions v2

GET and POST `/v2/seller/workspace/records/{section}/{id}` accept only
`expected_revision` and optional `organization_id`. Sections are bids, offers and
questions. They delegate to auction or communications respectively at
`/internal/v2/seller-records/{section}/{id}` with the original bearer, request
reference, actor and organization. These are published additive interfaces;
connected producer implementation remains required. GET returns `action-schema.json`.
A source record rechecks current identity, membership, record permission and revision;
it returns only the seller-safe row and explicitly allowed actions. Bids are read-only;
offers allow reasoned decline; questions allow a bounded reply. No acceptance,
allocation, payment, private evidence or ceiling enters this interface.

POST uses `command-schema.json`; the source must atomically bind the operation to
actor, business, record, watch, expected revision, action and exact text, with its
receipt and outbox. Repeating the identical operation returns the same durable
receipt after restart; conflicting reuse denies. The source checks the watch and
current permission even for retries. A successful response binds the operation and
watch and advances revision, or returns an explicitly pending/held row with its
responsible person and review time. Timeout or lost response is uncertain: retry
that exact operation and body. No automatic retry occurs. Commands are limited to
16 KiB and text to 2,000 characters. Each source call has a 600 ms bound.
401/403 clears private display, 409 requires current-record review, and unavailable
results cannot authorize another action. Deterministic fixtures include success,
denied, stale, lost response and identical duplicate. Source receipt, restart,
revocation and conflicting-duplicate connected proofs remain deferred.

The versioned endpoint `POST /internal/v2/seller-workspace/events` receives
`catalog.listing.revised.v1` from Catalog with a Communications service audience.
The subject equals `listing_id`. Data contains exactly `listing_id`, `revision`,
`seller_id`, nullable `organization_id`, `status: "published"` and `is_demo`.
The workspace retains only a higher listing revision.
