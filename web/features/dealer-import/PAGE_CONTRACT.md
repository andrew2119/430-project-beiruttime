# Dealer import page contract

Route: `/seller/import`.
A signed-out visitor is asked to sign in and returns to this page.
A person with no dealer business is told who the page is for.
A person with several dealer businesses chooses one; the address carries the choice.

The only remote read before a command is the public name of each of the person's dealer businesses.
An import is sent only when the dealer asks for it, and each result page is read only when asked for.
Identity or selected-business changes remount the form and clear its private state.
Nothing is kept in browser storage.
An unconfirmed import keeps its exact reference and unchanged list for another attempt.
The site's language switch changes the words without remounting the form.

Page size and first-frame timing remain unmeasured.
