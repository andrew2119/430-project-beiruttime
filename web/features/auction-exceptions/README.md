# Auction exceptions page

This page changes no bid.
Retracting a ceiling and removing a bid are not built, because both change bids that other people placed.
The page says so in plain words in both languages and offers no form, button or field.

The only auction exceptions are the seller's own, on an auction nobody has bid on:
a cancel at any time before the end, and ending early once the auction has started.
Both live in the auction studio (`/seller/auctions`, the auction policy panel) and are served by
`POST /v1/auctions/{auction_id}/exceptions` in the Auction kernel module.
A cancel completes only after Orders frees the watch.

The page links sellers to the auction studio and everyone else to operations support.
It reads no record and keeps no state, so its delivery contract is static with no read.
Visual checks in both languages and themes, desktop, a 390 by 844 viewport, keyboard and a physical phone are still owed.
