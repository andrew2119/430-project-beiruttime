# MiddleTruncate

One line of an email address or a file name that shortens from the middle, so the part that tells two values apart stays whole.
The start shrinks behind an ellipsis while the domain or the file extension stays on screen.

- Source: `packages/ui/src/foundation/middle-truncate.tsx`
- Import: `import { MiddleTruncate } from '@beirut-time/ui/foundation';`

## When to use

- An email address or a file name in a row, a labelled field or a card head where the space is narrower than the value.
- Lists of values that share a long start and differ at the end, such as addresses on one domain or numbered photo files.

## When not to use

- Names, titles and prose: let them wrap, or end-truncate secondary text.
- Amounts, dates, references and anything a person compares: give them the room instead.

## How to use

```tsx
import { MiddleTruncate } from '@beirut-time/ui/foundation';

export function ContactEmail({ email }: { email: string }) {
  return <MiddleTruncate text={email} kind="email" />;
}
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### `MiddleTruncate`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `text` (required) | `string` |  |  |
| `kind` (required) | `MiddleKind` |  |  |
| `className` | `string` |  |  |

### Other exports

- `splitMiddle(text: string, kind: MiddleKind): [head: string, tail: string]`
- Types: `MiddleKind`
<!-- props:end -->

## Rules

- Pass the whole value: the text is never cut, so a screen reader, find in page and a copy all read it in full.
- Put it in a box that can shrink (`min-inline-size: 0`), or it has nothing to shorten against.
- When the shortened value is the only place it is shown, show the whole value somewhere the person can reach, such as the detail view.
