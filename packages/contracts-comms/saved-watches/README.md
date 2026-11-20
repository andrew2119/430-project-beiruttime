# Private saved watches v1

Commands, lookup and reads require current personal identity. There is no organization-owned list. A caller cannot nominate a different owner. Initial revision is zero; removals retain a revision tombstone. Mutations and their immutable operation receipt commit together. A retry uses the original operation and payload, including after an uncertain response. Lookup returning no receipt is pending, never permission to invent success. No financial or custody authority is published.

The source port returns only public watch facts: watch identity, monotonic source revision, available/sold/unavailable state, public title, integer USD cents, public bid sequence, fixed scheduled-end UTC instant, canonical event occurrence UTC instant, sample marker and canonical cancellation status. No private ceiling, evidence or recipient address crosses this boundary. A source invalidation triggers a fresh canonical read; its payload is never a sale or ending fact. Price and bid alerts require an observed change; first saves establish the initial source snapshot. Ending becomes due at scheduled end minus 30 minutes and is obsolete at equality with end. Withdrawal, no-bid cancellation and an amended scheduled end suppress old pending ending claims. Removed public details remain a labeled saved row.

The source, identity and inbox ports must use authenticated, bounded calls, with a maximum two-second invocation including body reads and no hidden retries. Uncertain authority fails closed. The inbox receiver must atomically deduplicate `notice_id`, recheck current personal access, save revision (a retry may retain an older save revision only while its category subscription has remained continuously enabled) and canonical source revision (for a historical price, bid or sold occurrence, a newer revision is permitted only while the current source remains compatible: available and uncancelled for price/bid, sold for sold; for an ending-only claim, a newer revision is permitted only with the identical scheduled end and current available, uncancelled state), and commit personal inbox availability before acknowledging. Notice opening rechecks current watch access. Optional saved notices never substitute for, suppress or change required outbid notices. A failed recipient channel cannot remove a committed personal inbox notice. No live channel delivery is represented here.

`schema.json` validates the immutable command. `contract.json` gives operation paths and revision/error rules. `fixtures.json` is deterministic sample data for success, denial, stale revision and uncertain/lost responses. The immutable result envelope is declared in `index.ts`; organization, review actor and review time are null for personal saves. These are local contract fixtures, not connected acceptance.

Receipts retain the source revision for a new save. Preference-only changes and removals use an explicit null because they assert no source fact. The owner-private record read includes removed-row revisions so saving again can review the current tombstone before committing. An older or conflicting canonical response never restores an obsolete availability label.

Public change notices retain the canonical occurrence time rather than polling time. Ending occurrence is scheduled end minus 30 minutes. Delivery retries retain the original immutable occurrence payload; a newer ordinary bid revision cannot erase an unchanged fixed-end claim.

Canonical read watermarks are retained separately from the alert observation snapshot. Reading newer public facts prevents older facts from restoring availability without consuming an undispatched change. Preference updates retaining ending keep the original occurrence payload and action binding; disabling ending or removing the save retires its pending occurrence.

The private record read includes nullable `ending_since_revision`, the start of the current uninterrupted ending subscription. The receiver accepts an older ending `save_revision` only when the current saved record still enables ending and `ending_since_revision <= save_revision <= revision`. Disabling ending or removal clears this binding atomically; a later opt-in starts a new binding.

A notice describes its retained occurrence, not a claim that its source revision is still latest. Unrelated newer revisions do not erase a price change, bid or sale. The receiver preserves the immutable source revision and occurrence time while rechecking current compatible state; withdrawn or cancelled stock suppresses price and bid claims.

Every enabled category has an owner-private `alert_subscriptions` entry with `since_revision` and canonical `source_revision` at opt-in. The store also retains the public facts at that boundary so later unrelated revisions cannot turn earlier activity into a new change. Price, bid and sold occurrences must be newer than that source boundary. A receiver accepts an older save revision only inside the category’s uninterrupted subscription, bounded by the current record revision. Unrelated preference edits preserve immutable queued occurrences. Disabling a category or removing the save retires its pending occurrences; re-enabling establishes a new boundary without consuming changes owed to other owners.

Canonical price, bid and sold activity is read through the retained occurrence operation in `contract.json`. Each occurrence carries its own immutable identity, source revision, UTC event time and sample marker. A complete bounded batch includes all activity after the observation revision through the requested revision, including changes that later reverse. An unavailable or incomplete batch leaves observation unchanged. The latest public snapshot only controls current compatibility; it cannot supply occurrence metadata. Ending occurrences continue to use the canonical fixed scheduled end.

Held notices retain a responsible operator identifier, escalation operator identifier, next action, hold time, 24-hour response deadline and 48-hour escalation deadline. Current scoped permission governs recovery reads and reconciliation. A reconciliation response uses a stable operation reference and expected recovery revision and authorizes a bounded retry cycle of the original notice, never a replacement notice. Unresolved cases escalate at equality with the escalation deadline. Assignment and escalation scheduling are required composition dependencies, not connected proof.

Catalog sends `catalog.listing.price-changed.v1` to
`POST /internal/v1/saved-watches/price-events` with data containing exactly
`listing_id` and `revision`. It sends `catalog.listing.withdrawn.v1` to
`POST /internal/v1/saved-watches/withdrawal-events` with the same fields and
`seller_id`, nullable `organization_id`, `status: "withdrawn"` and `is_demo`.
Both subjects equal the listing identifier. The receiver requires a Catalog
service token with Communications audience. A higher revision for a saved
listing prompts a fresh source read and a bounded read of retained Catalog
price occurrences. Orders supplies current availability before dispatch. Retained activity is
fanned out in pages of at most 32 subscriptions per transaction. Withdrawal
invalidates availability through the canonical read and leaves allocation and
buyer duties with their current owners.

The Catalog watch read reports whether the current public listing has an edit
awaiting reconciliation. Dispatch keeps an opted-in price notice pending
while that edit is open, preserving its occurrence identity and retry count.
Dispatch also keeps a price notice pending while withdrawal is unresolved.
Once either operation resolves, dispatch rechecks current availability and consent.
While an edit or withdrawal is unresolved, an unexpired ending notice stays
pending with its original identifier and attempt count. After resolution,
dispatch checks that the listing is available and its fixed scheduled end is
unchanged and still in the future. A buyer who opts in during the 30-minute
window can receive the ending notice after the initial subscriber scan.
The notice retains the same buyer, listing and scheduled-end deduplication key.

The personal notice read checks the current Identity principal and dispatches
a bounded batch for that subject before returning the inbox page. This path
uses the existing live principal check and requires no background access read.
The buyer gateway must register this path before the deployed buyer surface can call it.

Background notice delivery requires current personal access from Identity.
Communications calls
`GET /internal/v1/saved-watches/recipients/{subject_id}/access` with an
Identity-audience Communications service token. The response contains exactly
the requested UUID `subject_id` and a boolean `personal_access`. An explicit
denial withholds delivery and counts as a failed attempt. An unavailable or
mismatched response leaves the notice pending without consuming a delivery
attempt. On the fifth attempt, a failed delivery requires a named assignment
to enter held recovery. A successful delivery needs no assignment. The
scoped Identity read is an upstream handoff.

Set `BT_SAVED_WATCH_OPERATOR_ID` and `BT_SAVED_WATCH_ESCALATION_OPERATOR_ID`
to the two distinct operator UUIDs assigned to saved-watch delivery recovery.
On the fifth failed delivery, the hold retains both assignments and the
original notice identifier. Missing or invalid assignments leave the notice
pending at four attempts until the configuration is corrected.

Catalog binds the current auction snapshot to the listing and its timing
revision. The snapshot supplies the accepted bid sequence and cancellation
state, and the timing read supplies the fixed scheduled end. The Catalog
price activity window at `POST /internal/v1/saved-watches/{listing_id}/price-activity`
reports the inclusive `price_through_revision` of a complete price window.
It may end before the requested revision when more occurrences remain.
Communications commits each window with its queued occurrences and resumes
from that revision during scheduled observation. It records price progress separately from the all-activity cursor so bid and sold occurrences remain
eligible for catch-up once their owning services supply retained streams.

Communications deployment must supply `BT_SERVICE_AUTH_PRIVATE_KEY` for signed
Catalog and Identity reads. The corresponding verification key must be active
at both receivers. Without signing configuration, observation of a saved
listing returns 503 and the invalidation remains eligible for retry.
