# useMountFocus

A callback ref that moves focus to an element the moment it appears, once.
It is for content that appears because the person did something on purpose, such as a step that opens or a result that replaces a form.

- Source: `packages/ui/src/foundation/mount-focus.ts`
- Import: `import { useMountFocus } from '@beirut-time/ui/foundation';`

## When to use

- The heading or first control of a step that the person just opened, so a keyboard and a screen reader carry on from there.
- A result that replaces the form that produced it, so focus is not left on a control that no longer exists.

## When not to use

- Content that appears on its own, such as a live update or a message from the server: moving focus there interrupts the person.
- A dialog, a sheet or a popover: they place focus themselves.

## How to use

```tsx
import { useMountFocus } from '@beirut-time/ui/foundation';

export function SentNotice({ fromForm }: { fromForm: boolean }) {
  const focusOnMount = useMountFocus<HTMLHeadingElement>(fromForm);
  return <h2 ref={focusOnMount} tabIndex={-1}>Your offer was sent</h2>;
}
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### Other exports

- `useMountFocus<T extends HTMLElement>(enabled?: boolean): (node: T \| null) => void`
<!-- props:end -->

## Rules

- Pass `false` when the same content can also appear without the person asking for it, such as on a reload.
- Give an element that is not a control `tabIndex={-1}` so it can take focus without becoming a tab stop.
