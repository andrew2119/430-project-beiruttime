# Saved searches v1

Personal buyer scope only: current identity, no represented organization. Every read, command, receipt lookup and notice opening rechecks that scope. Wrong owners receive the same missing response as absent records. Names and criteria are private and excluded from events and logs. No evidence, contact details or arbitrary destination URLs are accepted.

| Operation | Method and path |
| --- | --- |
| List searches | GET /v1/saved-searches?offset=0&limit=20 |
| Save, replace, opt in/out or remove | POST /v1/saved-searches/commands |
| Recover an uncertain command | GET /v1/saved-searches/operations/{operation_id} |
| List personal match notices | GET /v1/saved-searches/notices?offset=0&limit=20 |
| Read or clear a notice separately | POST /v1/saved-searches/notices/{id}/{read\|clear} with expected_revision |
| Open a notice with current public visibility | GET /v1/saved-searches/notices/{id}/destination |
| Receive targeted publication | POST /internal/v1/saved-searches/events |
| Receive publication for subscription matching | POST /internal/v1/saved-searches/publications |

`Command` is immutable for an operation reference. Same owner/reference/body returns the original durable receipt; a different body returns 409 operation_conflict. Save creates at revision zero, replaces at the exact current revision, and cannot restore a removed identifier. Removal is a tombstone. At most 100 searches per buyer, 20 per list page. No result count is a save prerequisite. Notifications require explicit opt-in. Stored amounts are integer USD cents; forms accept exact dollars.

Pending means no acknowledgement was received: retain the exact reference and body, look it up or retry it. 404 lookup is not proof that a concurrent request cannot finish. 409 stale_revision requires current read and explicit review before a new operation. 401/403 deny, 503 unavailable and timeouts never imply success. Validation errors use invalid_filters or invalid_range as search does. The presentation translates these codes in place.

## Canonical provider boundary

Composition supplies `saved_search_catalog` with asynchronous `validate(criteria) -> Validation`, `match(publication, criteria, semantics_revision) -> Match`, and `visible(listing_id, source_revision) -> bool`. Calls have a 600 ms limit. Native delivery calls the scoped Catalog `POST /internal/v1/saved-searches/match-batch` read with one publication and at most ten criteria and semantics-revision pairs. Catalog returns matches in request order and shares the current availability check within each batch. Delivery needs at most ten batch reads for 100 subscriptions. The delivery transaction has an eight-second deadline including storage; any timeout rolls back notices and receipt for the same occurrence to retry. Validation returns unchanged criteria and a retained canonical semantics revision. Matching must use Catalog's actual publication facts and canonical aliases, normalization, ranges and sale modes at that revision. It must bind every publication identifier and revision. This module never duplicates matching semantics or reads another service's tables. Missing or malformed provider data is unavailable. No local fixture is a runtime fallback.

The authenticated Catalog event is `catalog.listing-published.v1`, subject listing_id, with Publication as data and envelope time equal to published_at. Process at most 100 subscriptions for one explicit recipient per delivery; the producer supplies `recipient_id` in data. Catalog also emits `catalog.saved-search-publication.v1` to the separate publication receiver with the same subject and time binding and exactly Publication as data. A durable worker selects a bounded page of active, opted-in recipients from the private subscription index and records durable work for each recipient before advancing the page cursor. Each recipient has an independent transaction and retry schedule. A failed recipient remains queued while other recipients progress. The subscription index stays in Communications. Both receivers bind the occurrence ID to the listing ID and canonical publication time. A second occurrence ID for that publication is a conflict. Each subscription can receive one notice per occurrence. Occurrences strictly earlier than the save or alert re-enable instant do not notify. Equality is eligible. Changes to criteria reset that instant. Delivery and receipt are atomic. A failed match rolls back the entire bounded delivery for stable retry. No mail/device delivery is claimed.

Catalog checks current Discovery availability for every sort before confirming
a match. A completed withdrawal produces no match. While a withdrawal is
pending or changes during matching, Catalog returns 503 and delivery retries
with the original occurrence. A denied withdrawal allows the same occurrence
to be evaluated against the restored listing. Delivery also retries while a
listing edit awaits reconciliation, including restoration of the auction fence,
when the current authority cannot be read, or when a published auction awaits
its timing record.

Before reserving the occurrence for a targeted publication, Communications
posts the Publication to Catalog's scoped `POST /internal/v1/saved-searches/verify-publication`
read, even when the recipient has no eligible searches. Catalog returns a
boolean by checking the original publication event ID and revision against
its retained publication event and binding the listing, watch, time and sample
marker. Targeted delivery also supports publications from before the
subscription-matching handoff was introduced.
Before reserving a queued occurrence, Communications verifies the retained
Catalog handoff through `POST /internal/v1/saved-searches/verify-handoff`.
A failed verification leaves the occurrence slot available. Matching rechecks
the retained handoff before issuing a notice. Both delivery paths normalize
publication timestamps to UTC for replay and receipt hashing. A validated legacy
receipt with an equivalent offset is updated to its UTC digest on replay.
A subscription write holds the scan boundary through commit, so the recipient
cursor cannot pass an eligible subscription while its write is still open.

Before writing a notice, Communications checks current personal buyer access
with an Identity-audience Communications service token at
`GET /internal/v1/saved-searches/recipients/{subject_id}/access`.
The response contains exactly the requested UUID `subject_id` and a strict
boolean `buyer_access`. An explicit denial processes the occurrence without
writing a notice. An unavailable or malformed response rolls back delivery
and leaves queued work pending or returns 503 for targeted delivery to retry.
The scoped Identity read is an upstream handoff.

Communications deployment must supply `BT_SERVICE_AUTH_PRIVATE_KEY` for signed
Catalog and Identity reads. The corresponding verification key must be active
at both receivers. Without signing configuration, publication verification
returns 503 before reserving the occurrence or queuing recipients.

The native module provides a personal inbox for these notices.

## Page admission dependency

The proposed customer route is `/saved-searches`, with reusable view `web/features/saved-searches/view.tsx`. The executable page entry and navigation are withheld until shared admission is supplied. The localized shared loading boundary is supplied. Shared page-delivery admission must select the canonical shell with its root page-read provider before connected use. The additive registration is not active composition. The route must not join frozen migration debt. The current `web/lib/page-speed/pages.json` schema admits only internal routes and internal views; adding this customer route requires the owner to extend that schema and its rejection tests as well as register the entry and view. The existing internal demonstration read policy must not be assigned to these private reads. These shared changes are outside this module's ownership.

The requested admission has the following source contracts; none is a measured delivery verdict:

| Method | Current contract and remaining proof |
| --- | --- |
| Ready before press | No route admission or full destination payload warming is present. Admission, approved shell composition and a no-request-at-press measurement remain required. |
| Data on intent | Both reads intentionally use `warm: 'open-only'`; no private read occurs on intent. Any future warming needs an explicit safe-read decision by the shared owner. |
| Retained answers | Shared memory cache only, partitioned by current access scope. Search keys are `['saved-searches', fingerprint, 'searches', offset]`; notice keys substitute `'notices'`. Each request uses limit 20 and returns server totals. Identity/access changes invalidate the shared scope. |
| Content during refresh | The exact cached answer remains visible during refresh, with freshness zero. A different page key uses its own answer; no previous-page placeholder is requested. |
| First frame | The reusable view supplies row skeletons while no answer exists. The owned route loading boundary uses the shared PageLoading shape. No private answer is embedded in an initial document. Cold-load geometry and both themes remain unmeasured. |
| Arrival | The shared arrival component is keyed by selected tab. Interruption, reduced motion and revisit behavior require visual measurement. |

Page-size gates, bilingual desktop and actual 390-pixel viewport checks, keyboard flow, first-frame measurements and physical-phone review remain release prerequisites. Registration alone does not establish any of those results.
