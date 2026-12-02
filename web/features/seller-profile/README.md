# Public seller page

The feature-local `delivery-contract.json` declares the public route. The view
uses shared PageFrame and PageHeader composition and its read uses usePageRead.
The shared scope owns cancellation, access-bound answers and retry behavior.
The read key contains subject, page and stable operation reference. Locale changes
and retries retain that reference; changed access replaces it. The reference is kept
for the tab in session storage under the seller and page, so a document reload reuses it,
and it never appears in the address, which stays /{lang}/sellers/{id}. It grants no access.
An address still carrying an old profile_read value is read once and then cleaned.

Identity comes from the identity service. The watches on sale come from the public
discovery search for the same seller, with its own cursor, and carry no count.

Current permission is checked on every request. Identity is hidden during refresh
and failures. Private evidence and contacts never enter the public projection.
Missing history stays unavailable rather than becoming zero.

Completed sales come from the public orders read
`GET /v1/sellers/{seller_id}/completed-sales`: listing and release date only, newest first,
at most 100, never a buyer, order or price. Each line names the watch from its public record,
or says the watch is no longer listed. A short note says these are demo sales.
Buyer reviews open on the reviews page.
Fixtures do not prove a connection on a running site.

Ready-before-press and data-on-intent remain deferred. Answers are retained only
within the shared access scope; refresh hides identity pending current permission.
Initial placeholders use the shared PageLoading composition. Arrival, first-frame
theme and direction belong to the root shell. Page-size measurement remains owed.

The shared language control still requires its owner's in-place update and query
retention. The local mounted check covers locale changes, stable operation retries,
and access changes, but does not establish behavior through that shared control.
Browser keyboard flow, both themes and languages at a measured 390-pixel viewport,
physical-phone feel and connected recovery/restart proof remain owed.
