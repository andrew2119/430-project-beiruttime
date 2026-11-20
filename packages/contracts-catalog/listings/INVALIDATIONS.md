# Listing invalidations

`POST /internal/v1/listing-invalidations/events` requires a service token with
Catalog audience and a subject equal to the envelope's registered source.
The envelope subject must identify the resource named below. A successful
recheck retains a monotonic watermark in each source's revision stream.

| Source | Type | Subject |
| --- | --- | --- |
| Auction | `auction.opened.v1`, `auction.rules-updated.v1` | Public auction snapshot ID |
| Orders | `orders.watch-registered.v1`, `orders.fenced.v1` | Watch resource ID |
| Orders | `orders.reserved.v1`, `orders.state-changed.v1`, `orders.intake-recorded.v1` | Order resource ID |
| Orders | `orders.commitment-expired.v3` | Order ID, bound to its current watch and listing |
| Eligibility | `eligibility.private-review-changed.v1` | Review case ID |
| Identity | `identity.private-seller-reviewed.v1` | Reviewed subject ID |
| Identity | `identity.business-onboarded.v1`, `identity.business-status-changed.v1` | Business ID |
| Identity | `identity.membership-changed.v1` | Member subject ID, scoped to the business |

Each sending service must register its own Catalog destination with `CatalogDestination` from
`bt_contracts.catalog.listings.invalidations`, passing the sending service name.
The adapter selects the scoped receiver only for the exact source and type in
the table and forwards the existing Catalog-audience service token. The default
Catalog ingress continues to serve moderation. Identity's private-seller
review and Orders commitment expiry retain their separate Communications
destinations. Eligibility consent and decision events retain their
customization destination.

The following sender registrations are pending in the source owners’ changes.

| Sender | Registration |
| --- | --- |
| Auction rules relay | Wrap its Catalog client with source `auction`. |
| Orders allocation relay | Wrap its Catalog client with source `orders` and keep the separate inbox client. |
| Eligibility consent relay | Wrap its Catalog client with source `eligibility`. Only private-review changes use the listing receiver. Consent and decision deliveries use the customization receiver. |
| Identity private review relay | Register the existing `catalog` destination with a wrapped client for source `identity`. Sign that delivery for Catalog audience and keep the Communications audience for `communications-private-review`. The Identity outbox is shared, so this registration also claims the business and membership rows addressed to Catalog. Reviewed events already enqueue both destinations. Assigned events enqueue only the inbox destination. |

Every sender must pass its existing Catalog client to the adapter when
constructing the relay destination map. Register the wrapped client under the
existing `catalog` destination key so pending outbox rows use the scoped path
on retry. Preserve each envelope and its event ID.

Local verification passes emitted envelopes through the adapter and
uses substitutes for the scoped reads below. Connected verification remains
pending until the sender registrations and authority reads are available.

The following current-read handoffs require a Catalog service token addressed
to the authority that owns the resource. Each response returns exactly the
listed binding and a positive integer `revision`.

| Authority | GET path | Binding in response |
| --- | --- | --- |
| Orders | `/internal/v1/listing-invalidations/orders/{order_id}` | `order_id`, `watch_id`, `listing_id` |
| Eligibility | `/internal/v1/listing-invalidations/cases/{case_id}` | `case_id` |
| Identity | `/internal/v1/listing-invalidations/subjects/{subject_id}/reviews/{review_id}` | `subject_id`, `review_id`, `application_id`, `application_revision` |
| Identity | `/internal/v1/listing-invalidations/businesses/{business_id}/members/{subject_id}` | `business_id`, `subject_id` |

The Orders read covers generic orders regardless of whether a commitment quote
exists. Commitment expiry binds the scoped order read to the event watch and
listing and separately rechecks the current watch revision and listing.
