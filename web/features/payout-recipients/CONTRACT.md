# Recipient page connection

The page uses the shared page composition (`PageFrame`, `PageHeader`, `PageBody`) and the shared foundation controls.
It serves two pages with one form.
`/seller/payout-recipient` serves only the signed-in private seller's own personal recipient; it asks with no business, and a denied read shows the denied state.
`/business/payout-account` (`business.tsx`), under the business tabs, serves the selected business's payout account, the one its shop sales are released to.
The business is the one in `?organization_id=` when the person works for it, else their linked business, else their first; with several, a business picker changes the address.
Only an owner of that business (the `business.staff.manage` permission) may read or change it; anyone else, and a person with no business, sees "Only the shop owner can manage the payout account" without any read.
A business account is paid by Whish Money or OMT Pay only, never a bank.
No recipient, code, password, proof or operation is written to browser storage.
Locale changes keep the mounted form; access fingerprint changes remount it, and an access change clears every private value at once.

## Current read

The read is defined once in `read.ts` as `recipientRead` and mounted with the shared `usePageRead`.
Its key is `['payout-recipients-v1', access fingerprint, subject, selected organization]`; language is intentionally absent.
A business's read, change and lookup carry `?organization_id=` so identity selects that business for the request; a private seller's carry none.
It is `open-only`: hovering or focusing a link never asks for it, and it is read only when this page opens.
Its freshness is zero, so a kept answer is shown while the page asks again and is replaced by the current one.
Answers are checked against the schema, the subject and the organization before they are kept.
A kept answer never authorizes a change; orders rechecks authority on every command.

## Changing the recipient

A change takes two steps.

1. Details: the seller picks a method and enters a reference. Only test references starting with `synthetic_` are accepted for now; the form says so.
   Continuing creates one operation reference, computes the change's record value in `change.ts` and reads the current second-factor status.
   If the second factor is not enabled, the page says so and links to account security; no change is sent.
2. Verify: the shared `SensitiveProofForm` asks for the current password and a fresh authenticator or recovery code.
   Identity issues a single-use proof bound to the person, the session, the action (`seller_payout`, or `business_payout` with the business for an owner), the record value and the recipient revision being replaced.
   The record value names the business, or `-` for a private seller.
   The page then sends the change with that proof once.

Orders checks the revision before spending the proof, so a stale page keeps its code.
It then consumes the proof at identity exactly once and only then writes the new version.
A change without a proof, with a used or expired proof, or with a proof for another change is refused with `verification_required`, and the page asks for a fresh code.

The operation reference and its exact body stay in component memory until the change is settled.
When the answer is uncertain, the page offers to check the same change again: it looks the operation up first and sends the same body again only if nothing was saved.
A saved answer must carry the operation reference and the revision after the one it replaced; it is shown as the current recipient straight away and the shared read is asked again.

## Delivery methods

- Route readiness belongs to the root destination owner; this page adds no private prefetch.
- Intent warming is off for this private read.
- Kept answers use the root access-partitioned memory and are replaced as soon as the page asks again.
- Refresh keeps the current answer visible; the reload action asks again.
- Loading appears only before the first answer; an unavailable read offers reload.
- No arrival animation or speed claim is added.

Size, timing and first-frame measurements, and the browser and phone matrix, remain owed.
