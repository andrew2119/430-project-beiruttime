# Job changes

A buyer asks the business to change something on a paid order, and the business accepts or declines.
An answer records agreement only: it changes no price, no money and no order state.

The Orders service owns the records (`services/orders/modules/order-changes`).
The buyer asks on the order page (`changes.tsx`, shown by the orders detail view).
Staff who can read the order answer on that page; any staff who may answer can do so on `/business/job-changes` (`view.tsx`), which lists up to 20 requests, waiting ones first and oldest first among them.
The order page shows the newest 20.
A paid order takes requests only while no refund or release of its money is open or done and no money review exists; one request waits at a time.
Both reads are defined in `read.ts` and are asked through the shared page read hook.
Each command keeps its operation key until the service confirms it or the text changes, so pressing again with the same text records it once.
After every send the page reads the requests again, and nothing more can be sent until that read is back.
If the read fails, the page says what it shows may be out of date, holds every send and offers to try again.
