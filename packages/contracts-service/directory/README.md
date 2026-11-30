# Service directory and movement V1

Directory owner: Service Operations. Movement owner: Catalog.

- `GET /v1/directory/businesses?purpose=servicing|customization&limit=20&after=<uuid>` returns published profiles revalidated against current Identity onboarding. Only active official brands/dealers are public; customization requires an active brand and the customization capability. Dependency failure returns 503, never cached eligibility.
- `GET /v1/directory/businesses/{organization_id}` returns the same public projection.
- `GET /v1/directory/providers/{organization_id}` is the Intake V1 eligibility projection: `{organization_id,official:true,active:true,kind:"brand"|"dealer"}` only after the same published-profile and fresh Identity checks. Inactive/unpublished businesses return no proof; these markers concern business onboarding, never watch inspection or work completion.
- `PUT /v1/directory/businesses/{organization_id}` requires current selected organization and `business.jobs.write`, `expected_revision` (0 creates), and `Idempotency-Key`. The service checks current Identity onboarding before publication.
- `POST /v1/directory/choices` persists the current buyer's destination/capability selection; this is not an appointment, accepted service job, custody receipt or work pass.
- `GET /v1/directory/choices/current` reads that buyer's saved choice only.
- `GET /v1/directory/maintenance/{organization_id}/choices?limit=20&after=<choice id>` lets a business with the selected organization's current `business.jobs.write` grant see the customers' current choices of that business, newest first: `{items:[{id,purpose,revision,chosen_at}],next_after}`. `revision` is the version of the customer's request, which a diagnosis names when it is saved. Identifiers only: no customer name, account id, contact or capability detail is returned, and another business's choices are never listed. An `after` that is not one of this business's choices returns 422 `invalid_cursor`.
- `GET /v1/options/movement?brand_id=<uuid>&limit=20&after=<uuid>` returns current brand-supported movements with a bounded cursor. `GET /v1/options/movement/{id}` restores a specific currently published option even when it lies beyond the first page.
- `PUT /v1/options/movement/{id}` requires the selected brand's `business.stock.write` grant; stores identified caliber, case/dial/hand/function compatibility and indicative quote impact in integer minor units.
- `POST /v1/options/movement/selections` requires a signed-in buyer, expected selection and option revisions, and `Idempotency-Key`; saves an owner-private selection with `supported_for_review` or `manual_review`, never a physical feasibility pass.
- `GET /v1/options/movement/selections/current?brand_id=<uuid>` restores only the current actor's selection. Saved selection/units survive locale and reload.

Identity Businesses V1: `GET /internal/v1/principal?organization_id=<uuid>` selects a current held organization using the frozen CurrentPrincipal contract. `GET /v1/businesses/{organization_id}` returns `{id,public_name,kind,capabilities,state,revision,sample,platform_onboarded,authenticated_business,independent_watch_authentication_required:false}`. The adapter requires an exact ID, active state, true onboarding/authenticated-business flags and the currently declared coarse `servicing` or brand-only `customization` capability. Fine-grained directory claims can never enlarge those onboarding capabilities. Service profile publication uses `business.jobs.write`; brand movement publication uses `business.stock.write`, both in the selected organization's current grant. Consumer fixture tests implement this published V1 seam; connected-service proof is recorded separately.

All writes use PostgreSQL transactions and outbox intent. Request replay is scoped to actor, command and key; different content with an existing key is a conflict. Revision checks run under the same transaction lock. Demo fixtures are explicit authorized API imports, never boot-time seeds.

## Durable event intent

Versioned events are `service.directory-published.v1`, `service.directory-choice-saved.v1`, `catalog.movement-published.v1` and `catalog.movement-selected.v1`. Each uses contracts-core EventEnvelope V1 with exact data `{resource_id,revision}` and its owning service as source. No scope text, contact, configuration, quote amount or private buyer evidence is emitted. The relay signs a 60-second RS256 token with configured Identity issuer, `type:service`, `sub:service-operations|catalog` and `aud:communications`. The owning runtime must forward `BT_SERVICE_AUTH_PRIVATE_KEY`; the receiver verifies its matching `BT_SERVICE_AUTH_PUBLIC_KEY`. Missing producer signing configuration waits without claiming rows or reporting delivery. The L11 Compose fragment forwards this setting for Service Operations; Catalog's runtime owner must forward it for the movement module.

The canonical non-auction receiver is `POST /internal/v1/inbox/events` (Communications Events V1). Both producers adapt only the foundation relay path, preserving the same bounded client/pool, authenticated headers, original envelope ID and durable backoff. `/internal/v1/events` remains Auction-only.

Communications must explicitly register the exact four type/source pairs above using the strict `CareEventData` model in `events.py` (structural companion `event-data.schema.v1.json`) and the four deterministic `fixtures/*-{published,saved,selected}.v1.json` envelopes. Revision is a strict integer from 1 through 2147483647; resource_id is a UUID; unknown fields are refused. These are **receipt-only** events: validate the payload and commit the inbox receipt without inventing a recipient or notice. No service appointment, work request, watch/work pass or feasibility approval may result.

First commit acknowledges `200 {accepted:true}`; an identical envelope ID acknowledges `200 {accepted:false}`. That is receiver persistence, not personal notification or business approval. Until those pairs are registered, refusal leaves durable pending intent; the screen never claims notification delivery. A signed transport-fixture acknowledgement proves relay mechanics only, not real Communications acceptance. Fixtures are synthetic contract examples, never runtime fallback data.

## Business choice notice V2

`service.directory-choice-saved.v2` adds one field to the V1 data: `organization_id`, the chosen business and the only recipient.
Exact data is `{resource_id,revision,organization_id}` (strict `BusinessChoiceEventData` in `events.py`, structural companion `event-data.schema.v2.json`, fixture `fixtures/directory-choice-saved.v2.json`).
The envelope subject equals `organization_id`; unknown fields are refused, so no customer name or other customer detail can be carried.
`BUSINESS_NOTICE_PRODUCERS` names the single type/source pair.
Service Operations sends V2 through the relay destination `business-notices`, adapted to `POST /internal/v1/inbox/business-notices/events` in Communications with `aud:communications`.
Communications stores one notice per business and returns `200 {accepted:true}` on first commit and `200 {accepted:false}` for an identical envelope ID; the same envelope ID with different facts answers 409.
Until Communications serves that receiver, delivery fails and the intent stays pending with durable backoff, so no notice is lost.
V1 stays registered as a receipt-only event, so V1 envelopes already queued are still accepted.
