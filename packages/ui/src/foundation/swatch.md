# Swatch

A data colour drawn on the page, such as a strap or dial colour a business entered, taken only when it is a six-digit hex colour.
The colour reaches the page as a custom property and nothing else, so a bad value simply draws no colour.

- Source: `packages/ui/src/foundation/swatch.tsx`
- Import: `import { Swatch, SwatchColors } from '@beirut-time/ui/foundation';`

## When to use

- A small chip that shows a colour someone entered, such as a strap or dial colour: use `Swatch`.
- An SVG picture whose shapes take colours from data, such as a watch face preview: wrap the shapes in `SwatchColors`.

## When not to use

- A colour the design owns, such as a status, an accent or a surface: use the colour tokens in the stylesheet.
- Any colour that is not data: never pass a token or a literal through a swatch to get around the style rules.

## How to use

```tsx
import { Swatch, SwatchColors } from '@beirut-time/ui/foundation';

export function StrapColor({ swatch }: { swatch: string }) {
  return <Swatch className="strap-swatch" color={swatch} />;
}

export function DialPreview({ dial }: { dial: string }) {
  return <svg viewBox="0 0 40 40" aria-hidden="true">
    <SwatchColors colors={{ dial }}>
      <circle cx="20" cy="20" r="18" fill="var(--bt-swatch-dial, var(--surface))" />
    </SwatchColors>
  </svg>;
}
```

```css
.strap-swatch { inline-size: 2rem; block-size: 2rem; background-color: var(--bt-swatch-color, transparent); }
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### `Swatch`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `color` (required) | `string` |  |  |
| `className` | `string` |  |  |

### `SwatchColors`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `colors` (required) | `Record<string, string>` |  |  |
| `children` | `ReactNode` |  |  |
<!-- props:end -->

## Rules

- `Swatch` sets `--bt-swatch-color`; its class paints the chip with `var(--bt-swatch-color, transparent)`.
- `SwatchColors` sets `--bt-swatch-<name>` for each name in `colors`; each shape paints with that property and a token fallback.
- Only names of plain lower-case words and six-digit hex values pass; anything else is dropped, so always give a fallback.
- This is the only file allowed to write a data colour into a style; the interface rule check rejects any other inline colour.
