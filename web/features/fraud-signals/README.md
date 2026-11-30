# Fraud signals page

`/operations/fraud-signals` is an operator page.
It lists the listing reports the signed-in reviewer has claimed on Trust & safety, and shows the checks recorded for the chosen one.
Holding a report is what permits a check: the trust service refuses a missing, unassigned or non-listing report with one answer.

Run check sends one POST that names the exact record last read.
Repeating it while that record is unchanged reuses the same operation id, so a lost answer cannot record two checks.
A changed record is read again before another attempt.
A warning asks for manual review; the page offers no ban, hold or other consequence.

Both reads are shared page reads, keyed by access fingerprint, and open-only: private data is never warmed on intent.
Refused access renders no private record, and an access change remounts the page.

Speed, size and browser proof are owed; the delivery contract records this.
