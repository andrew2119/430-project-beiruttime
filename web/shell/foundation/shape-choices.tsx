'use client';
import { Segmented } from '@beirut-time/ui/foundation';

/** A row of choices whose page has not answered yet: the page's own switch, drawn held, with its first choice
 * marked as an address without a choice opens it. The switch keeps its words and its box, so the header does
 * not move when the page draws the live one. */
export function ShapeChoices({label, choices, locale}: {label: string; choices: readonly {value: string; label: string}[]; locale: 'en' | 'ar'}) {
  return <Segmented disabled label={label} value={choices[0]?.value ?? null} locale={locale} options={choices} onValueChange={() => {}}/>;
}
