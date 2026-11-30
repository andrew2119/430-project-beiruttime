# Orders disputes

Orders holds the seller payout while a dispute is open and applies each Trust disputes binding once.
The order is the dispute subject.

## Routes (internal, caller's bearer)

- `GET /internal/v1/disputes/{order_id}/source`: the parties, a member of the order's business, or a `disputes.review` holder who is not a party; anyone else gets 404.
- `GET /internal/v1/disputes/orders?role=buyer|seller&offset=`: the caller's paid and held orders, 50 a page.
- `POST /internal/v1/disputes/{order_id}/apply`: the binding exactly as Trust hashed it; answers `confirmed`, `pending` or `denied` with the same binding hash.

## Rules

- Receipt comes from the custody module's `buyer_received(tx, order_id)`, loaded by path from `../custody/received.py`.
  Until it exists the watch counts as not received, so nothing can be held.
- Each binding is checked against the current source under the order lock; any change is `denied` (`stale_source`).
- `financial_operation_id` is the idempotency key; the same id with a different binding hash is 409 `operation_conflict`.
- Open: a party only; a pending payout release answers `pending`, a confirmed one `denied`; one hold per order.
- Release: the assigned reviewer only; the hold becomes `released`.
- Refund: the assigned reviewer only, the watch price only (never the buyer fee or business fee).
  The hold becomes `refund_reserved` and the answer stays `pending` until a refund money step whose `request.dispute.financial_operation_id` matches confirms (`refunded`, `confirmed`) or declines (back to `held`, `denied`).

## For other Orders modules

`holds.py` is the only way in: `dispute_hold_open(tx, order_id)` must block payout, and a missing table counts as held.
`dispute_decision(tx, order_id)` gives the money reader the reviewer's permitted refund.

## Tables (additive, held=live-272)

`L13_0001_dispute_holds.sql` creates `l13_dispute_holds` and `l13_dispute_applications` with `IF NOT EXISTS`; nothing existing changes.
Undo, only before any dispute is recorded:

```sql
DROP TABLE IF EXISTS l13_dispute_applications;
DROP TABLE IF EXISTS l13_dispute_holds;
```
