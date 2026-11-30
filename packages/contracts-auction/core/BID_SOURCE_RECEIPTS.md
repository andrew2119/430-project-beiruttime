# Auction bid source receipt v1

`GET /v1/auctions/{auction_id}/bid-receipts/{sequence}?kind=bid_accepted|outbid`
requires a current individual buyer bearer. Omit `kind` for `bid_accepted`.
The producer resolves the stored `auction.bid-accepted.v1` occurrence with the
exact auction and accepted sequence. The buyer may see `bid_accepted` only
for their own accepted command. They may see `outbid` only for an occurrence
that displaced them or immediately beat their accepted challenge. An actor with
both bindings sees the same source event identifier for both kinds.

The response contains `event_id`, `auction_id`, `sequence`, `revision`, and
`kind`; it does not include other recipients, identities, a ceiling, or an
Inbox delivery claim. Missing, non-owned, or organization-scoped bindings are
404; a non-unique source fact is unavailable. An identical operation retry
returns the original event binding. Match all returned fields when reading
the same `event_id` and `kind` from the recipient's Communications receipt.
