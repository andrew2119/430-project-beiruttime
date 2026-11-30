# Inspection summary module

`api.py` is registered (`module.json`) and serves public reads only: one passport,
its signature check, and the newest passport of up to 50 watches. It needs
`BT_PASSPORT_PRIVATE_KEY` (Ed25519, PKCS#8 PEM) on the trust service; without it
these routes answer 503 and the rest of trust runs. Each stored passport keeps the
public key that signed it, so it still checks after the key changes.

No route issues a passport. The issuing factory in `routes.py` and `core.py` stays
unregistered until composition supplies current identity and a real provider
implementing the serialized guard in CURRENT_V1.md. No permissive provider or
accepted inspection is shipped. `fixtures.py` writes one sample passport under the
sample issuer, run by hand on the demo only and never on live:
It refuses without `BT_ENVIRONMENT=demo`:
`BT_ENVIRONMENT=demo BT_SAMPLE_LISTING_ID=<id> python -m bt_runtime.fixtures L20.passports demo`.

Use a durable database filename, injected signing key, pinned issuer key map
and authoritative UTC clock. Never generate a replacement signing key on restart.
Private bindings remain in restricted receipt storage and never in logs or public
responses. Back up receipts and verification keys together. Outbox delivery is
at least once with operation ID deduplication; no relay success is claimed here.

Public summaries always describe a historical inspection. A later modification
does not erase or update a signed record. Inspection scope is a fixed reviewed
claim, never arbitrary source text that could contain a serial or private owner.
