# Publication eligibility

The internal validation route accepts only the catalog service identity, with an
identity audience and the publication operation as its request key. Every retry
checks the active account, current grants and current private approval or active
business sales membership. It never replays a previous authorization.

The listing review boundary is `app.state.listing_eligibility_review`:
`await validate(tx, binding)` returns the published catalog eligibility response.
It must recheck listing ownership, identity digest and revision, assigned review,
consumed private photo challenge and canonical duplicate stock under fences held
through the supplied transaction. The response must match every request binding.
No evidence, serial or reviewer identity is returned.

Connected acceptance is deferred: a canonical review provider and publication
admission fencing are not installed here. Without that provider, authorized
sellers receive pending recovery details, never an inferred approval. Missing,
stale or malformed proof remains pending. Seller authority failures are denied.
