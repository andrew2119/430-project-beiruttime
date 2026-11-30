# NumberFlowStill

A figure that is plain text when it first draws and rolls its digits when its value changes.
The rolling digits load only on the first change, so a page full of figures costs nothing until one of them moves.

- Source: `packages/ui/src/foundation/number-flow.tsx`
- Import: `import { NumberFlowStill, NumberFlowLazy } from '@beirut-time/ui/foundation';`

## When to use

- A total, a count or a price that changes in place because of something the person just did, such as a quantity step or a live bid.
- `NumberFlowLazy` for a figure that is expected to change soon after it draws, so the first change already rolls.

## When not to use

- Figures that never change while the page is open: write them with the shared number formatter.
- A figure that is replaced by a different quantity: a new value of the same quantity rolls, a different quantity does not.

## How to use

```tsx
import { NumberFlowStill } from '@beirut-time/ui/foundation';

export function BasketTotal({ total, locale }: { total: number; locale: 'en' | 'ar' }) {
  return <NumberFlowStill value={total} locale={locale} format={{ style: 'currency', currency: 'USD' }} />;
}
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### `NumberFlowStill`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `value` (required) | `number` |  |  |
| `locale` (required) | `Locale` |  |  |
| `prefix` | `string` |  |  |
| `suffix` | `string` |  |  |
| `format` | `NumberOptions` |  |  |
| `className` | `string` |  |  |

### `NumberFlowLazy`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `value` (required) | `number` |  |  |
| `locale` (required) | `Locale` |  |  |
| `prefix` | `string` |  |  |
| `suffix` | `string` |  |  |
| `format` | `NumberOptions` |  |  |
| `className` | `string` |  |  |

### Other exports

- Types: `NumberFlowValueProps`
<!-- props:end -->

## Rules

- Arabic figures and a reduced-motion preference keep the still figure: the change is shown at once, without rolling.
- Pass the number and its format, never a formatted string, so both languages read the same value.
- While the rolling digits load, the figure on screen stays as it is; the digits then roll from it to the newest figure, so the hand-over is never seen.
- If the digits fail to load, the newest figure shows still, and the next change tries again.
- A changed prefix or suffix is a change, just as a changed value is.
