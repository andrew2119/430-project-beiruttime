# Shop payouts page

`/operations/payouts` is an operator page.
It lists the received shop sales whose money the signed-in operator is assigned to release, read from Orders.
Each card shows the shop, the sale, the amount, what reaches the shop after its fee, and where the buyer's window stands.

Release sends one POST bound to exactly the preview on the card.
Pressing again while that preview is unchanged reuses the same operation id, so a lost answer cannot pay twice.
Orders decides every release; the page only says its answer.
A refusal is listed in plain words on the card: the window still open, a missing payout account, an earlier release, or a sale not assigned to this operator.

The list is a shared page read, keyed by access fingerprint, and open-only: private data is never warmed on intent.
Refused access renders no private record, and an access change remounts the page.

Speed, size and browser proof are owed; the delivery contract records this.
