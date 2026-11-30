# Sales workspace delivery contract

The dashboard workspace uses the shared page-read boundary and its access-partitioned memory.
The read key is `seller-workspace-v2`, current access fingerprint and the exact
request address. The address includes selected business, tab, limit and each
independent source cursor. Catalog reads include business and their own cursor.
Locale is excluded from read identity. Private answers never enter browser storage.
A denial replaces the cached answer with a value-free denial; retries cannot expose
the preceding private answer. An outage retains the last answer with actions disabled.

The six delivery methods use the shared boundary: route readiness and intent
warming require shared page adoption; these private reads explicitly use
`open-only` and never warm private records before opening. Shared memory keeps
answers between visits, refresh draws retained content, skeletons appear only
without an answer, and AnswerArrival supplies the single answer arrival.
The shell remains responsible for the theme and font first frame. No production
readiness, bundle size or first-frame timing is measured here.

The workspace translates ordinary same-route language-link activation into client
navigation and refreshes the shared server locale after the address changes.
The existing shared provider and shell remain the locale authority. The workspace
and its access-scoped child keep their mounted identity, tab, independent cursor
history and pending references. Modified clicks retain ordinary link behavior.
A browser check of this navigation and retained state remains required.

The dashboard route declares its composition and read key in delivery-contract.json.
The root shell owns the canonical PageReadProvider; this feature imports no private
provider and adds no shell landmark, navigation or notification outlet. The shared
route adoption must supply that scope before connected rendering is accepted.
Locale stays outside read identity.

Bids, offers and questions link to the owned dashboard record screen with selected
business, record and expected revision. Opening rechecks current source authority.
Offers expose a reasoned decline and questions expose a bounded answer only when
the source explicitly permits them. Bids remain read-only and show a bilingual unavailable destination until auction management supports the exact selected business and listing bindings.
An uncertain command locks its exact body, original request address and operation
reference in access-scoped memory across return navigation and reopening, including
a changed record revision. Access changes clear that memory. Fifty unresolved
records are permitted; reaching the bound refuses another action without evicting
an unresolved reference. A settled receipt or definitive source rejection (401, 403, 404, 409 or 422) removes the retained command. A rejected revision requires returning to the workspace and opening the current record; uncertain delivery retains the exact operation and body. Browser
restart recovery still requires the source receipt lookup; memory is never storage.
Producer integration, durable source receipts and restart proof, the full visual
matrix, measured speed/size proof and physical-phone checks remain owed.

The shared page migration ledger, title baseline and provider-import ownership
checks still describe the previous dashboard. Their owner must reconcile those
records with this active route before acceptance. Connected render and navigation
proofs remain required; local route rendering does not certify them.
