# Saved-watch module

`Store` provides transactional private saves, operation receipts, canonical source snapshots and a durable deduplicated outbox. Its embedded database is a local development adapter. Supply one persistent file and a bounded `Providers` implementation; never use a temporary database for acknowledged service changes. Store access is serialized per instance, and write transactions serialize instances sharing the same file. Close on service shutdown. Observe canonical source invalidations and poll due endings even when no public bid changes. Dispatch at most 50 pending rows per invocation; schedule bounded retries using the same notice identifier. Per-row failures do not stop later recipients; least-recently attempted rows progress first. Five failed attempts retain a held outbox row with communications support as next actor, rather than inventing delivery. Support owns explicit reconciliation before any further retry.

`module.json` registers the persistent PostgreSQL store, personal routes, scoped
Catalog event receivers and bounded worker. The worker reads price occurrences
retained in Catalog and handles withdrawals as an availability recheck.
Its price cursor leaves the all-activity cursor available for bid and sale catch-up.
`routes.py` derives the owner from current authenticated identity. The module's
optional delivered notices are available through its personal notice read.
The saved-watch list reads a private page and its count together, releases
the database connection, then fetches current Catalog facts. Writes serialize
by watch, and save receipts also serialize by owner and operation reference.
The invalidation receipt, revision and observation commit together.

Connected bid, sale and ending sources and scoped operator reconciliation
require their respective source and authority integrations.
Required outbid delivery has its own independent path.

Public snapshot comparison is not an activity source. Implement `occurrences` with the retained complete canonical activity contract; fail unavailable rather than truncate or synthesize events. Each price read returns at most 200 occurrences and a complete revision window. Scheduled observation resumes from the last committed price revision.

Configure the named operators through `BT_SAVED_WATCH_OPERATOR_ID` and
`BT_SAVED_WATCH_ESCALATION_OPERATOR_ID`. Five failed attempts atomically
retain the hold and its deadlines. Scheduled dispatch advances overdue
response and escalation states even with no deliverable rows. `recovery`
reads one authorized record. `reconcile` atomically records an operator
response and stable receipt and permits five further attempts. It keeps the
original notice, source and save revision bindings. Current subscription
and source checks still govern every retry. Connected reconciliation requires
the scoped support boundary and its current `authorize_recovery` check.
