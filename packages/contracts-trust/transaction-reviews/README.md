# Transaction reviews v1

The operation lookup and command vocabulary are in `v1.json`. The deterministic examples are synthetic contract fixtures. They are not proof of a completed purchase.

The host supplies current authenticated actor, selected organization, scoped record permission and a bounded authoritative purchase read. The purchase fact includes purchase/watch/buyer/seller/organization, release state and authoritative UTC release time, source revision and retained quote/policy revisions. No projection grants permission. Source failure is unavailable; a lost command response is pending and retains its operation reference. Retry unchanged bytes. A changed payload requires a new operation after the old result is known.

The module serializes writes with durable receipts and an atomic privacy-safe outbox. One purchase key permits one review and one reply. Reports do not hide criticism. Reply authorship is retained privately. A reply author cannot adjudicate that content; older replies without retained authorship deny adjudication until resolved. Decisions require current independent assignment and retain their private reason. Public totals and distribution count visible reviews only; seller replies have no rating weight. Lists use twenty rows per page and server totals. Identity references, reports and decision reasons are excluded from public results.

Trust serves two of these operations from its own database: `create` and the public seller list. It reads the signed-in account from Identity and the purchase from Orders on every create, and both are unavailable rather than guessed. A sale by a person names no business, so `organization_id` is null in its command, result and stored review.

Reply, report, decide and operation lookup are not served yet. Their rules are held by the local reference repository in `model.py`, which supports isolated boundary checks; serving them must repeat denial, stale revision, timeout, duplicate and restart cases before acceptance.

The reviews page at `/reviews` shows one seller's public reviews (`/reviews?seller={seller_id}`) and lets a signed-in buyer rate each released purchase once. The seller page links to it. It reads released purchases from `GET /v1/releases/reviewable` on Orders, which answers `{items:[{purchase_id, watch_id, listing_id, organization_id, seller_id, released_at, source_revision, quote_revision, policy_revision}]}` for the signed-in buyer; `seller_id` is the identifier the seller page uses. It sends only the create command, and repeats the same command until the service gives a final answer. Before it offers a form it reads `GET /v1/transaction-reviews/mine?purchase={subject_id}` on Trust, one `purchase` for each listed purchase and at most 200, which answers `{items:[{purchase_id, rating, text}]}` with the signed-in buyer's own saved reviews among them. Any other account gets no item. A purchase with a review shows that review and no form.

The page offers no reply, report or decision action. Each of those commands requires the purchase's watch and retained revisions, and no read gives them to a seller, a reporter or a moderator.

The focused component command is `pnpm --filter beirut-time-web exec vitest run --config features/transaction-reviews/vitest.config.ts`.

The public list address names a seller by either the selling person or the selling business, so a business seller's page shows the reviews of every sale made for it.

The served list is newest first.

Public rows include a stable opaque `review_ref`, never the purchase reference. The report action passes this reference to its access-bound host. Report commands use it as `subject_id`; the module resolves the purchase internally before checking current record authority and source bindings. Lookup uses the same reference and operation. Other commands retain their purchase binding. Request serialization is bounded at 24,000 Unicode characters, accommodating all bounded text fields without language-dependent escaping.
