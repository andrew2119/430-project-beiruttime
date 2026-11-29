# Public seller page

The feature-local `delivery-contract.json` declares the public route. The view
uses shared PageFrame and PageHeader composition and its read uses usePageRead.
The shared scope owns cancellation, access-bound answers and retry behavior.
The read key contains subject, page and stable operation reference. Locale changes
and retries retain that reference; changed access or page replaces it. The public
profile_read query criterion preserves it on document reload and grants no access.
Pagination preserves other query criteria and the fragment.

Current permission is checked on every request. Identity stays on screen while
a held answer is read again and is hidden on a failure. Private evidence and
contacts never enter the public projection.
Missing history stays unavailable rather than becoming zero.

The engine's page table carries this route, so a seller link warms the profile's
first page on a glance or an open. The warm and the page share one operation
reference per person, seller and page, held for the access scope, so the press
finds the answer already held. Connected identity, business, released sales,
reviews and listing reads remain owed; fixtures do not prove those connections.

Answers are retained only within the shared access scope, on the shared freshness
clock. The route loading frame and the in-header PageLoading share one shape.
Arrival, first-frame theme and direction belong to the root shell. Page-size
measurement remains owed.

The shared language control still requires its owner's in-place update and query
retention. The local mounted check covers locale changes, stable operation retries,
and access changes, but does not establish behavior through that shared control.
Browser keyboard flow, both themes and languages at a measured 390-pixel viewport,
physical-phone feel and connected recovery/restart proof remain owed.
