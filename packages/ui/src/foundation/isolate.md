# Verbatim

Text set apart from the sentence around it, so it reads whole in either language.
`Verbatim` shows a reference exactly as written, left to right; `Figure` keeps a formatted number whole in the page's own direction and digits.

- Source: `packages/ui/src/foundation/isolate.tsx`
- Import: `import { Figure, Verbatim, ownWords, verbatim } from '@beirut-time/ui/foundation';`

## When to use

- `Verbatim`: an order number, a request or operation id, a watch model or reference code, a recovery code, an email address or a file name inside a sentence.
- `Figure`: a price, a total, a count, a revision number or a countdown that sits beside words, written by `formatMoney`, `formatAmount` or `formatNumber`.
- `verbatim()`: a reference inside a place that takes only a string, such as a field label, a page title or a notice.
- `ownWords()`: a person's name or a title they typed, inside a string, in whichever direction they wrote it.

## When not to use

- A typed field: it keeps its own `dir` and follows what the person types.
- A number on its own in a cell or a fact, with nothing around it to mix with: it already reads whole.
- A person's own words in markup: a bare `<bdi>` keeps their direction without forcing one.
- Never wrap a number in `Verbatim`: an Arabic page would show it left to right, out of step with every other number on the page.

## How to use

```tsx
import { Figure, Verbatim, formatMoney } from '@beirut-time/ui/foundation';

export function OrderLine({ id, totalMinor, locale }: { id: string; totalMinor: number; locale: 'en' | 'ar' }) {
  return <p>Order <Verbatim>{id}</Verbatim> · <Figure>{formatMoney(totalMinor, 'USD', locale)}</Figure></p>;
}
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### `Verbatim`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `children` (required) | `ReactNode` |  | The reference, exactly as it is stored. |
| `className` | `string` |  |  |

### `Figure`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `children` (required) | `ReactNode` |  | The number already written by formatMoney, formatAmount or formatNumber. |
| `className` | `string` |  |  |

### Other exports

- `verbatim(text: string): string`
- `ownWords(text: string): string`
<!-- props:end -->

## Rules

- Format a figure before it goes in: `Figure` sets it apart, it does not write digits.
- A reference is shown as written, so it is never translated or given Arabic digits.
- Every left-to-right run on a page goes through `Verbatim` or `verbatim()`; web/tests/format-gate.test.ts fails on a hand-made one.
