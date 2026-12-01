# Brand approvals page

`/operations/brand-grants` is an operator page.
It lists the brand quotes buyers have accepted and the grant issued for each, if any.
Issue grant is the operator review step: Eligibility checks the quote is still accepted and current, the request has a bound watch, assessor and approver, and the buyer's consent is active, then records one grant bound to that request, quote, amount, consent and reviewer.
The reviewer must be someone other than the buyer, the assessor and the approver; Eligibility refuses that with 403 `reviewer_not_independent`, and the page says another operator must review it.
Any other 401 or 403 reads as Access denied.
Catalog's brand Approve and Reject spend that grant once; after that the row shows Grant used and the step stays closed.

Issuing again for the same accepted quote returns the one open grant, so a lost answer is safe to repeat.
The step opens again only when the grant was replaced (the consent, quote or request changed) or ran out.

The list shows only what the review needs: request, quote, accepted total, when it was accepted, and the grant's status and expiry.
It is newest first, 50 at a time; Show older accepted quotes reads the next page from the cursor the last page returned, so an old acceptance is never out of reach.

The read is a shared page read keyed by access fingerprint and cursor, and open-only: private data is never warmed on intent.
Refused access renders no private record, and an access change remounts the page, dropping any older pages read under the old access.
Nothing is stored in the browser.

The routes exist only while Eligibility runs with `BT_ELIGIBILITY_GRANTS=1`; switched off, the page reads as unavailable.

Speed, size and browser proof are owed; the delivery contract records this.
