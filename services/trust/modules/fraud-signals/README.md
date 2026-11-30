# Fraud signal composition

`module.json` mounts `routes.py` on the trust service, with receipts in the trust database (`store.py`).
`core.py` holds the checks and the replay rules; the SQLite store beside it applies the same rules without a database server.

## Who may run a check

`provider.py` grants authority from a moderation case.
The caller must currently hold `moderation.review`, and be assigned to a listing report in `assigned` or `appealed` state, named by `case`.
A missing, unassigned or non-listing case gets the same `denied` answer.
The case row stays locked until the receipt commits, so a released case cannot be written against.
The seller, the reported subject, the reporter and every bidder are parties and may not review.

## Where the facts come from

Catalog answers the listing, its watch, its seller and the photographs that exactly match across listings.
Auction answers this seller's bids from the last 30 days and the bids on this watch.
Both are read with the reviewer's own token, inside one three-second lease, so the answer arrives before the browser stops waiting.
An unreachable or incomplete source is `unavailable`; more facts than the declared bounds is `invalid`.

Set `BT_IDENTITY_URL`, `BT_CATALOG_URL` and `BT_AUCTION_URL` where the default service names do not resolve.

## Limits

The local receipt is the only side effect.
Review is due within 24 hours and the assigned reviewer is the next actor.
No automatic restriction, financial action or evidence publication is emitted.
Retention scheduling and escalation of an unanswered review are not connected.
