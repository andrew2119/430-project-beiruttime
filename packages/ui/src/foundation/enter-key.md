# isCommitEnter

True only for an Enter that commits, never for the Enter an input method uses to confirm the word it is composing.
Arabic, Japanese and Chinese keyboards and a phone's predictive text all press Enter to accept a word, and that press must not send the form.

- Source: `packages/ui/src/foundation/enter-key.ts`
- Import: `import { isCommitEnter } from '@beirut-time/ui/foundation';`

## When to use

- Every key handler where Enter submits, moves on, adds an item or places a bid.
- A field that commits on Enter without being inside a form that submits by itself.

## When not to use

- A plain form submitted by its own submit button: the browser already holds the submit back while a word is composing.
- Keys other than Enter.

## How to use

```tsx
import { isCommitEnter } from '@beirut-time/ui/foundation';

export function TagEntry({ onAdd }: { onAdd: (tag: string) => void }) {
  return <input aria-label="Tag" onKeyDown={event => {
    if (!isCommitEnter(event)) return;
    event.preventDefault();
    onAdd(event.currentTarget.value);
  }} />;
}
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### Other exports

- `isCommitEnter(event: ReactKeyboardEvent \| KeyboardEvent): boolean`
<!-- props:end -->

## Rules

- Return early when the guard says no, before anything else the key handler does.
- Keep reading both signals: older Safari reports a composing Enter only through key code 229.
