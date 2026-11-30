# Saved watches

`/saved` is a buyer's private list of saved watches, with the alerts chosen for each one and the updates they produced.
`/saved-searches` and `/following` are the other two private lists, and the three pages link to each other with one tab row.
The card on a watch page saves that watch and follows its seller.

The page reads are `saved-watches.v1` (access fingerprint and offset), `saved-watch-alerts.v1` (access fingerprint) and `saved-watch-record.v1` (access fingerprint and watch).
All three warm only when the page opens, so private data is never fetched for a public hover.
Freshness is zero, and an answer already on screen stays visible while the same page refreshes.
Pages hold 20 rows with server totals.
Language changes keep the mounted choices, pagination and pending change in memory, and a new access fingerprint remounts the private view.
Nothing private is written to browser storage.

A confirmed change refreshes the current read.
A change with no confirmed answer keeps the exact command for retry and holds back other edits.
A stale or denied answer asks for a fresh look first.
A sold or unavailable watch stays in the list and says so, and only offers the alerts that can still happen.
Removing a saved row never removes the watch.
Money is formatted from exact integer cents in either language.
