# RangeCalendar

A month grid for picking a first and a last day, with the range drawn as one band between them.
The first press starts the range and the second ends it, in either order; until then the band follows the pointer and the keyboard.
Weeks start on Sunday and the grid always holds six of them, so turning the month never moves what is under it.

- Source: `packages/ui/src/foundation/range-calendar.tsx`
- Import: `import { RangeCalendar } from '@beirut-time/ui/foundation';`

## When to use

- Picking the days something runs, such as the first and last day of an auction.
- Any pick of two days where seeing the days between them helps.

## When not to use

- A single day: a range calendar asks for two presses.
- A time of day: pair the calendar with a time `Input` for each end instead.
- A date far in the past or future, such as a birth date, where paging month by month is slow: use a date `Input`.

## How to use

```tsx
import { useState } from 'react';
import { RangeCalendar } from '@beirut-time/ui/foundation';

export function RunDays() {
  const [days, setDays] = useState({ from: '', to: '' });
  return <RangeCalendar label="Auction days" from={days.from} to={days.to} today="2026-11-30" min="2026-11-30"
    onPick={(from, to) => setDays({ from, to })}
    messages={{ previous: 'Previous month', next: 'Next month', pickFirst: 'Pick the first day', pickLast: 'pick the last day', days: count => `${count} ${count === 1 ? 'day' : 'days'}` }} />;
}
```

## Props

<!-- props:start -->
<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->

### `RangeCalendar`

| Prop | Type | Default | What it is for |
| --- | --- | --- | --- |
| `label` (required) | `string` |  | The calendar's name, read before its days. |
| `from` (required) | `string` |  | The first picked day, as "2026-12-05", or empty. |
| `to` (required) | `string` |  | The last picked day, as "2026-12-12", or empty. |
| `onPick` (required) | `(from: string, to: string) => void` |  | Called with both days, earliest first, once the second one is pressed. |
| `today` (required) | `string` |  | Today, as "2026-11-30", in the time zone the days belong to. |
| `min` | `string` |  | The earliest day that can be picked. |
| `locale` | `"en" \| "ar"` | `'en'` |  |
| `messages` (required) | `RangeCalendarMessages` |  |  |
| `className` | `string` |  |  |

### Other exports

- Types: `RangeCalendarMessages`
<!-- props:end -->

## Rules

- Days are calendar days written as "2026-12-05", in the time zone the page means; the calendar does no time zone sums.
- Pass `today` in that same time zone, so the marked day is the reader's day there.
- Pass `min` when days before it cannot be picked, such as the days before today for something that has not started.
- Name the calendar with `label`; a screen reader announces it before the days, and each day is read as its full date.
- Pass `locale`, so the month, the weekdays and the digits are written the page's way.
- Write every message in the page's language; `days` gets the count and writes the whole phrase, so plurals stay right.
