# Customization watches

A buyer links a watch they own to the customization request they sent, and Catalog keeps that link as the request's current watch.
Orders is the only service Catalog accepts a watch link from (`POST /internal/v2/customization-requests/{id}/owned-watch`).

## Routes

- `GET /v1/customization-watches/{request_id}`: for the buyer who sent the request.
  It answers the request's kind of watch, its current revisions, the current linked watch, the buyer's latest link and the watches the buyer owns.
- `POST /v1/customization-watches/{request_id}` with `{order_id, request_revision, expected_binding_revision}` and an `Idempotency-Key` header.
  It answers 200 when Catalog kept the link, 202 while the link is still on its way, and 409 when Catalog refused it.

## Rules

- A buyer owns a watch when their own sale of it was released to the seller, with no open money reconciliation and no later released sale of that watch.
  A paid purchase whose money is still held is not ownership yet.
- Only a request about the buyer's own watch (`watch_context` of `owned_watch`) takes a link; a request for a new watch from the brand is refused plainly.
- Only the buyer who sent the request may link a watch to it, never a business acting for them.
- The ownership check and the retained link are written in one transaction under the watch lock every purchase of that watch takes.

## Delivery

Each link is retained in `l15_watch_links` before Catalog is called, with its own operation id and a source revision one above the request's previous link.
The route makes the first attempt and `relay.py` retries due links every two seconds, always with the same retained command.
A lost answer is therefore harmless: Catalog replays the operation it already kept instead of linking twice.
A Catalog refusal is final for that operation; the buyer reloads and links again with a new operation.
