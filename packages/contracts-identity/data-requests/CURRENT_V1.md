# Data requests, version one

`GET /v1/data-requests` answers the signed-in member's deletion state.
`POST /v1/data-requests/deletion` records or withdraws the request after a password check.
`POST /v1/data-requests/export` answers the member's own identity records after a password check.
A wrong password answers 422 with `invalid_password`, because the member is still signed in.
Both commands count against the same per-address and per-account budgets as password confirmation.
The download is the member's own copy of a bounded summary of their records, given at once.
It is not the operator-run export described in the eligibility privileges contract: it holds no evidence file and no other person's identifier, and it opens no operation that could be restored.
The identity records are read together, so one failed read fails the whole download; the browser then adds the lists held by other services and names any it could not read.
No command erases anything.
