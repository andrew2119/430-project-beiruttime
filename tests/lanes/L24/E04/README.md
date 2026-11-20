# Synthetic migration and restore preparation

Run `python tests/lanes/L24/E04/run.py` with the repository Python environment.
The command prints a versioned result manifest to standard output. It writes no
result records into the repository. Test stores live only in temporary folders.

`contract.json` defines operation lookup, binding requirements, states, limits,
retention and remaining proof. `fixtures.py` supplies deterministic synthetic
role, seller and business combinations. No seeded state establishes an accepted
bid, payment, inspection, receipt, completed job or payout.

The migration checks read all nine committed module registrations and compare
checksums against their SQL bytes. They exercise the shared migration runner's
failure rollback, retry, duplicate, changed checksum and unknown-ledger handling
through a transactional substitute. They do not execute domain SQL.

The restore model copies nine isolated synthetic stores and private file metadata
to a fresh private destination. It checks file bounds and integrity, applies
current deletion tombstones before copying files, refuses absent current facts,
and reports missing files explicitly. A destination is never a serving root.
Reads recheck current scoped bindings, revocation and retention at each access.
An old active-case flag cannot override current retention. Case preservation
is limited to reviewed identity/possession proof and requires current case and
assignment assertions bound to the file, every read binding, the same case and matching positive revisions. Both must be active and
the case must explicitly need the evidence. Missing, revoked or cross-scope
assertions deny access; revision mismatches return stale. No caller override
can extend retention. Unsubmitted uploads remain inaccessible at and after seven
days, including with valid case assertions; audit references expire at one year.
All fixtures are private test inputs; there are no public previews or customer-facing screens in this change.

Replay only looks up the original bound operation, with at most two timeout
attempts. Unknown results remain pending. A stored receipt cannot authorize a
new effect. The local receipt replacement demonstrates reopening a result,
not crash-safe production durability. Reconciliation returns findings and
holds only; it cannot call a journal, release funds or manufacture custody.

Connected finishing remains owed for I07, O08, S11 and A10: actual provider
schemas and operation lookup, all nine database restore/migration execution,
file and metadata backup consistency, current tombstone/revocation watermarks,
durable inbox/outbox receipts, process interruption, concurrent retries,
retained quote and journal totals, and current custody/dispute/release facts.
Replace each substitute with its producer's exact version and repeat success,
denied, stale, timeout, duplicate and lost-response cases. An old backup must
not restore a deleted file, revoked grant, charge or payout.

Database execution, connected stacks, release execution and browser/device
checks require separate-machine clearance. These local checks do not establish
integration or release acceptance. No interface or page has been added, so
frontend lint, type checks and visual checks are outside this diff's scope.
Full external schema validation remains deferred; the local check verifies the
declared fixture fields, scalar constraints and UTC follow-up values directly.

## Connected PostgreSQL restore

From the repository root, run:

```
/opt/bt/bin/python tests/lanes/L24/E04/connected.py --run-dir "$RUN"
```

This command requires a running native stack, PostgreSQL 17 client/server
executables on PATH, an unprivileged operating-system user able to run initdb,
and an unused local port (55439 by default; override with `--restore-port`).
It neither starts domain services nor calls payment, email or SMS providers.
The source is restricted to 127.0.0.1:54329. RUN must be outside the checkout.
It consumes RUN/native-v1.json with schema_version 1 and
services.<domain>.env.BT_MIGRATION_DATABASE_URL (or BT_DATABASE_OWNER_URL).
Runtime credentials are never used as an owner fallback. All nine databases
must be distinct. Configuration files must be regular private 0600 files.
Passwords are passed through a restricted child environment, never command
arguments, output or summary records.

The connected input prerequisite is RUN/e04-inputs.json, also 0600. Its shape is:

```
{
  "schema_version": 1,
  "origin": "connected",
  "probes": {
    "I07": {"domain": "identity", "operation_ids": ["<actual operation id>"], "query_id": "<reviewed producer read version>"},
    "O08": {"domain": "orders", "operation_ids": ["<actual operation id>"], "query_id": "<reviewed producer read version>"},
    "S11": {"domain": "service-operations", "operation_ids": ["<actual operation id>"], "query_id": "<reviewed producer read version>"},
    "A10": {"domain": "trust", "operation_ids": ["<actual operation id>"], "query_id": "<reviewed producer read version>"}
  },
  "file_store": {
    "domain": "identity", "root": "<private actual file-store directory>",
    "operation_ids": ["<actual operation id>"], "query_id": "<reviewed current file read version>"
  }
}
```

Run input selects a query_id from the code-owned PRODUCER_READS registry;
SQL in run input is rejected. The registry is currently empty because reviewed
producer reads establishing durable operation provenance are unavailable.
The command therefore fails closed with verified_producer_read_unavailable:I07;
no supplied query or origin label can turn that absence into connected proof.
Registering a read requires review of its version, fixed domain, durable
operation lookup, exclusion of seeded records and derivation of all assertions
from current producer facts. This applies to file metadata reads as well.

Producer queries run read-only with operation_ids bound as `$1` (a text array).
Each probe must return exactly one row per requested actual operation, with
operation_id, passed=true, and these Boolean columns all true:

- I07: deletion_preserved, revocation_preserved, retention_preserved.
- O08: principal_preserved, fees_excluded, journal_balanced.
- S11: actual_receipt_preserved, current_checks_preserved, custody_preserved.
- A10: dispute_hold_preserved, release_authority_preserved, totals_preserved.

Queries must derive these assertions from the producer's actual records and
current scoped authority, including retained quote amounts, principal-only
refunds, journal totals and current custody/dispute/release facts. Constant
SELECT results, seeded operations and substitutes are not connected proof.
The adapter does not create producer records. Until producers supply their
reviewed registry entries and real operation ids, these capabilities remain missing.
The file query must return current=true, file_id, tombstoned, checksum (SHA-256)
and size from current metadata and deletion facts, including deleted files.
It runs against the source immediately before the private file restore; bytes
are checked against those facts, and tombstoned files are omitted. Missing
current facts, missing retained files, mismatched bytes and unsafe identifiers
fail the run. The private file destination is never served.

Each database dump uses an exported repeatable-read snapshot, held open until
pg_dump completes. Canonical complete-row hashes and counts cover every user
table, including migration, journal, custody and durable operation records.
Producer assertions must pass both on that source snapshot and the restored
database with identical results. Snapshots are per database, not a distributed
transaction: run with domain writes and file mutations quiesced for a coherent
cross-domain backup. This command does not claim to coordinate live writers.

The command initializes a fresh private PostgreSQL 17 cluster, restores all
nine dumps, creates the private NOLOGIN runtime role e04 required by the
shared runner for owner e04_owner, then tests transactional migration failure/rollback, retry,
duplicate, checksum rejection and unknown-ledger rejection against each private
database using the shared migration runner. It verifies that all original rows
remain identical afterward. Source databases receive read-only queries only.
The temporary cluster is stopped and its dumps and files removed on exit.

RUN/scenarios/e04/summary.json is private and contains the source revision,
scenario ids, passed/failed states, original operation ids, measured seconds for
the complete connected exercise, database row counts and digests, and named
missing capabilities. Valid operation references, including file-store references,
are retained even when a producer read is unavailable; database restore and
migration cases list the combined references covered by the exercise. Invalid
reference lists are omitted without discarding other valid lists. Retaining
references does not establish connected acceptance. It contains no row values
or credentials. All required
cases must pass to return zero; incomplete runs return nonzero and never count
local tests as connected. Connected execution remains deferred until run on the
native stack with producer inputs. Successful synthetic checks alone establish
no connected acceptance.

Focused checks (no service connections):

```
/opt/bt/bin/python -m pytest -q -p no:cacheprovider tests/lanes/L24/E04
```
