# useConfirm

The one yes-or-no confirm window: ask a question and wait for the answer.
The hook returns a function that opens the window and resolves true for the confirm button, and the window itself to draw on the page.

- Source: `packages/ui/src/foundation/confirm.tsx`
- Import: `import { useConfirm } from '@beirut-time/ui/foundation';`

## When to use

- An action that destroys, cancels or withdraws something the person cannot get back, such as cancelling a booked appointment.
- An action that commits the person to something, such as paying or sending, when the page has no review step before it.

## When not to use

- An action that can be undone: do it at once and offer the undo instead.
- A question that needs more than a yes or a no, such as a reason or an amount: use `Dialog` with its own form.

## How to use

```tsx
import { Button, useConfirm } from '@beirut-time/ui/foundation';

export function CancelBooking({ onCancel }: { onCancel: () => void }) {
  const [confirm, question] = useConfirm();
  const ask = async () => {
    if (await confirm({ title: 'Cancel this booking?', description: 'The time goes back on sale.', confirmLabel: 'Cancel booking', cancelLabel: 'Keep booking', destructive: true })) onCancel();
  };
  return <>
    <Button raised variant="destructive" onClick={ask}>Cancel booking</Button>
    {question}
  </>;
}
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### Other exports

- `useConfirm(): [(question: ConfirmQuestion) => Promise<boolean>, ReactNode]`
<!-- props:end -->

## Rules

- Draw the returned window once in the same component, or the question never shows.
- Set `destructive` when the answer destroys, cancels or withdraws something, so the confirm button reads as dangerous.
- Label both buttons with what they do, never a bare yes and no.
