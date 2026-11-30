# Data requests, version one

`GET /v1/data-requests` answers the signed-in member's deletion state.
`POST /v1/data-requests/deletion` records or withdraws the request after a password check.
`POST /v1/data-requests/export` answers the member's own identity records after a password check.
A wrong password answers 422 with `invalid_password`, because the member is still signed in.
Both commands count against the same per-account budget as password confirmation.
They add nothing to the per-address budget, because Identity sees the web server's address for every member, so that budget is shared by everyone.
The download is the member's own copy of a bounded summary of their records, given at once.
It is not the operator-run export described in the eligibility privileges contract, and it opens no operation that could be restored.
The Identity answer holds no evidence file and no other person's identifier.
The orders, offers, bids and requests the browser adds are the member's own reads, which name the other party wherever those records already do.
The identity records are read together, so one failed read fails the whole download; the browser then adds the lists held by other services and names any it could not read.
No command erases anything.
