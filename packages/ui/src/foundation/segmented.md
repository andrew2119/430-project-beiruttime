# Segmented

The one toggle and tab row: a raised bar of options with one thumb that slides under the current one.
Options sit on one line where they fit, move their pictures above their labels where the row is tight, and otherwise scroll sideways in a single row.

- Source: `packages/ui/src/foundation/segmented.tsx`
- Import: `import { Segmented } from '@beirut-time/ui/foundation';`

## When to use

- A row of sections that each have their own page: give every option an address, and the row is navigation made of links.
- Tabs that swap the content under them: pass `semantics="tabs"`.
- A pick of one value from a few short ones, such as a view, a filter, a language or a theme.

## When not to use

- A single on or off setting: use `Switch`.
- A choice that needs a sentence to explain each option: use a list of `Radio` controls.
- More options than a person can take in at a glance: use `Select`.

## How to use

```tsx
import { Segmented } from '@beirut-time/ui/foundation';

export function GuidanceFilter({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return <Segmented label="Guidance" value={value} onValueChange={onChange} options={[
    { value: 'all', label: 'All guidance' },
    { value: 'commercial', label: 'Fees and returns' },
  ]} />;
}
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### `Segmented`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `label` (required) | `string` |  |  |
| `value` (required) | `string \| null` |  |  |
| `onValueChange` | `(value: string) => void` |  |  |
| `options` (required) | `readonly SegmentedOption[]` |  |  |
| `semantics` | `"choice" \| "tabs"` | `'choice'` | `tabs` for a row that swaps the content under it; `choice` for picking a value. Ignored when options have addresses. |
| `orientation` | `"horizontal" \| "vertical"` | `'horizontal'` | `vertical` stacks the options in a column, such as a section index beside the page; the thumb then slides up and down. |
| `locale` | `"en" \| "ar"` | `'en'` |  |
| `disabled` | `boolean` | `false` |  |
| `className` | `string` |  |  |

### Other exports

- Types: `SegmentedOption`
<!-- props:end -->

## Rules

- Give every option in a row an icon, so the row can stack pictures over labels when space is short.
- Keep labels to a word or two, written in the page's language.
- Name the row with `label`; a screen reader announces it before the options.
- A row with addresses is navigation: its options are links and `onValueChange` is not called.
- With `semantics="tabs"`, give each option an `id` and the `controls` id of its panel, and name the panel by that tab.
- Pass `locale` when options show counts, so the numbers are written the page's way.
- Never draw a toggle or tab row another way; the rulebook has no opt-outs.
