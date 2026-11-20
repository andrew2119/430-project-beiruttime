# Current buyer activity v2

GET /v1/buyer-workspace/v2?view={view}&cursor={cursor} rechecks current identity,
individual buyer context and source record scope. Views are leading, outbid,
calendar, won, lost, no_sale, unpaid and released. Source Auction endpoints are
GET /v2/my-bids and GET /v2/my-results with the identical view, limit=50 and
opaque cursor. A provider must bind its cursor to actor, organization, filter
and source revision and recheck authority on every page. These source endpoints
are contracts, not claims of connected availability.

CurrentActivity has schema_version=2, state, items, total and next_cursor.
Available totals come from the source, including zero. An unavailable source
returns no items, null total and null cursor. No truncated-page count becomes
a total. Invalid, foreign, over-limit or mismatched view rows fail unavailable;
a current denied response denies the whole private read. One bounded source
read has a 600ms deadline. No response includes private ceilings or evidence.

Both source record kinds require is_demo; synthetic rows are visibly labeled.
CurrentBid records contain auction_id, listing_id, buyer_id, status, lifecycle,
current_price_minor, currency=USD, revision, starts_at and ends_at. The source
filters calendar to scheduled/upcoming and live/ending auctions using server
time. Timestamps are authoritative UTC and displayed as Beirut civil time.
CurrentResult is the exact results v2 contract. Communications removes buyer_id
from both source record shapes. A read never creates transaction authority.

Result rows carry listing_id separately from the physical watch_id. Watch detail
links use listing_id; the physical reference is never a Catalog route key.
