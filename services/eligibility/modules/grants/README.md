# Brand approval grants

Catalog's brand Approve and Reject need a grant from Eligibility.
This module issues that grant after an operator review, and lets Catalog spend it exactly once.

## The review step

An operator opens `/operations/brand-grants` on the site.
The page lists the brand quotes buyers have accepted, read from Pricing's `GET /internal/v1/brand-quotes/accepted`, newest first, 50 at a time.
`GET /v1/brand-grants?cursor=...` passes Pricing's `next_cursor` through, so older acceptances stay reachable.
Each row carries only the request, quote, accepted total and time, and the latest grant's status and expiry; a grant whose consent was withdrawn or changed shows `revoked`.
Issue grant (`POST /v1/brand-grants` with `{"quote_id": ...}`) checks, in order:

1. The caller is an operator with `identity.membership.manage`.
2. Pricing still lists the quote as accepted, and its `/internal/v3/quotes/{id}/validation` answer is current.
3. Catalog's request is at the quote's revision and has a bound watch, assessor and approver.
4. The reviewer is not the buyer, the assessor or the approver (403 `reviewer_not_independent` otherwise; the table holds the same rule).
5. The buyer's latest consent for the request draft is active (409 `consent_required` otherwise); the consent row is held while the grant is written.

The grant binds the request and its revision, brand, buyer, watch, quote and its revision, the accepted total and currency, the consent and its revision, and the reviewer, assessor and approver.
It is valid for seven days.
Issuing again for the same quote returns the one open grant when every binding, including assessor and approver, is unchanged.
Once that grant is spent, issuing again for the same quote and revisions returns the spent grant (200, `consumed`) and never a fresh one.
A changed quote, request, consent, assessor or approver revokes the older grant and issues a new one.

## What Catalog calls

These follow the seam Catalog's `brand-decisions/authority.py` already calls; only the Catalog service may call them.

- `GET /internal/v1/grants/requests/{request_id}?purpose=brand_approval`: the current grant with its bindings, `current`, `consent_status` and `consent_revision`; 409 `grant_required` when none is open.
- `POST /internal/v1/grants/prepare`: the `Idempotency-Key` header must equal the body's `operation_id`; every binding, including the approver, must match the grant, which must still be current with active consent.
  It records a receipt and echoes the bindings with `status: prepared`, or `denied` on any difference.
  Repeating a prepared operation checks the grant and consent again, so a consent withdrawn in between answers `denied`.
- `POST /internal/v1/grants/consume`: needs the matching prepared receipt, holds the consent row, marks the grant used and answers `succeeded` with `current: true`.
  Repeating the same operation returns the same answer.

## Settings

| Variable | Use |
| --- | --- |
| `BT_ELIGIBILITY_GRANTS` | `1` turns these routes on; anything else answers 404. |
| `BT_PRICING_API_URL` | Pricing, for the accepted list and quote validation. |
| `BT_CATALOG_API_URL` | Catalog, for the request and its bindings. |
| `BT_SERVICE_AUTH_PRIVATE_KEY` | Signs the calls to Pricing and Catalog as `eligibility`. |

## Database and the way back

`migrations/L01_0001_grants.sql` only adds the `eligibility_grants` and `eligibility_grant_receipts` tables.
It is safe to run twice and touches no existing table, column or row.

The way back is to set `BT_ELIGIBILITY_GRANTS=0`.
The routes then answer 404, Catalog's Approve and Reject go back to unavailable, and the tables stay in place unused.
Never drop them on live.
