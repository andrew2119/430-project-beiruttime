# Private messages page

`/messages` is the members' private conversation page, registered by `web/registrations/L22.ts` with its navigation entry, gateway paths and the watch-page contact card.
`/messages/photos` redirects to it, because photos travel inside a conversation.

- `view.tsx` restores the session and shows either the list (ten conversations a page) or the one named by `?conversation=<id>`.
- `conversation.tsx` reads the thread status and its newest messages, refreshes about every fifteen seconds while the tab is visible, and sends text, photos, read markers, blocks, reports, appeals and paid-held delivery contacts.
- `photo.tsx` reduces a chosen photo to a JPEG of at most 1600 pixels on its longest edge before upload, and reads protected photos with the session credential into a canvas, so no shareable address exists.
- `watch-slot.tsx` opens a conversation from a watch page; the service decides who may talk about that watch.
- `operation.ts` keeps one command until its receipt is known: an uncertain reply is looked up before the identical command is sent again.

Nothing private is written to browser storage.
A change of account remounts the page.
Every read is keyed by the current access and a denied refresh hides what was already shown.

Business conversations, assigned moderation of reports and message notices are not composed yet.
