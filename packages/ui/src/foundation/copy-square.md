# CopySquare

A small square button beside a value that puts the value on the clipboard.
The copy mark turns to a green tick for a moment and a notice confirms the copy, or a notice says the browser refused.

- Source: `packages/ui/src/foundation/copy-square.tsx`
- Import: `import { CopySquare, copyText } from '@beirut-time/ui/foundation';`

## When to use

- A reference, a code or an address shown on the page that a person will paste somewhere else, such as a support reference they quote to the help desk.
- Beside the value itself, so it is plain what the square copies.

## When not to use

- A copy action with words, such as "Copy search link": use a `Button` and call `copyText`, then say the result in the page's own words.
- A value the person never needs outside the site: leave it as text.

## How to use

```tsx
import { CopySquare } from '@beirut-time/ui/foundation';

export function SupportReference({ reference }: { reference: string }) {
  return <p>
    Support reference: <bdi dir="ltr">{reference}</bdi>
    <CopySquare value={reference} label="Copy support reference" copiedMessage="Support reference copied." failedMessage="Copying did not work." failedDescription={reference} />
  </p>;
}
```

```tsx
import { Button, copyText, toast } from '@beirut-time/ui/foundation';

export function CopyLink({ href }: { href: string }) {
  return <Button variant="outline" onClick={async () => {
    if (await copyText(href)) toast.success('Link copied.');
    else toast.error('Copying did not work.', { description: href });
  }}>Copy link</Button>;
}
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### `CopySquare`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `value` (required) | `string` |  | The exact text that goes on the clipboard. |
| `label` (required) | `string` |  | What the square copies, read by a screen reader: "Copy email address". |
| `copiedMessage` (required) | `string` |  | The notice after a copy: "Email address copied." |
| `failedMessage` (required) | `string` |  | The notice when the browser refuses: "Copying did not work." |
| `failedDescription` | `string` |  | A second line for the refusal notice; the value itself is a good choice, so it can still be read. |
| `className` | `string` |  |  |

### Other exports

- `COPIED_HOLD_MS`: `1400`
- `copyText(value: string): Promise<boolean>`
- Types: `CopySquareProps`
<!-- props:end -->

## Rules

- Keep the value on the page beside the square: a copy the browser refuses leaves the person reading it.
- Give the square a label that names the value, never a bare "Copy", since a screen reader hears only the label.
- Write every message in the page's language; the square adds no words of its own.
