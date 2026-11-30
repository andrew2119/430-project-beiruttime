# Following

`/following` lists the sellers a buyer follows, with a switch for new listing notices and the notices received.
The follow button appears on the watch page next to the save button.

The page reads are `seller-follows.v1` (access fingerprint and page) and `seller-publications.v1` (access fingerprint and page).
Both warm only when the page opens, and private data is never fetched without the current access scope.
A refresh keeps current content on screen, and only a first answer shows placeholders.

A change with no confirmed answer keeps the exact command for retry and holds back other changes.
Language changes keep that command and the current page, and only a new access scope remounts the view.
Nothing private is written to browser storage.

A denied read, change or notice destination hides private content and drops the pending command.
A refresh, an unavailable answer or a language change cannot bring hidden answers back.

Each notice has its own mark-read and clear controls.
Opening a notice neither reads nor clears it.
Clearing removes the notice from the list after the confirmed refresh and does not unfollow its seller.
