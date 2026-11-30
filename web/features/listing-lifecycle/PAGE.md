# Listing availability

The signed-in seller sees their listings by name, newest first, thirty at a time.
Every listing links to its editor.
A published listing also links to the withdrawal page, which opens the withdrawal for that listing.
A member of several businesses chooses one by its public name.
Record references appear in link addresses only, and nobody is asked to type one.

A published listing can be paused, which hides it from buyers until the seller resumes it.
A withdrawn listing can be relisted, which returns it to the drafts to be published again the normal way.
A watch held by an order, a reservation, a bid or an auction cannot be changed, and the page says so.
A change whose answer is lost is finished by pressing the same button again.
A listing stays up until it is sold or withdrawn, so there is nothing to renew, and the page says so.

The earlier typed change request asked for record references and has been removed.
The change buttons call the listing service directly; the older calls in `form.ts` and `client.ts` are not used by this page.

The page reads through the shared page read, keyed by the signed-in access, the business and the page position.
Changing the language keeps the same page and refreshes only the language.

Owed: pictures at 1440 and 390 from a hosted gallery run, and a walk by a signed-in seller on the live site.
