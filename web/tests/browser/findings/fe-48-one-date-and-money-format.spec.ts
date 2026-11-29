import { expect, test } from '@playwright/test';
import { formatDate, formatDateTime } from '../../../../packages/ui/src/foundation/numbers';
import { chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import { openForReading, PENDING_NOTE, READING_ROUTES, readingText, shownDates } from '../helpers/reading-text';

/**
 * FE-48: every date and time reads in the one shared form with the Beirut label
 * ("29 Nov 2026, 4:50 AM Beirut"), and every amount in the one money form per
 * language ("2,100.00 USD", "٢٬١٠٠٫٠٠ USD"). The source gate in
 * `web/tests/format-gate.test.ts` keeps raw formatting out of web/.
 */
// The two date shapes written out here, so a change in the formatter cannot move the check with it.
const DATE = {
  en: /^\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}(, (1[0-2]|[1-9]):[0-5]\d (AM|PM) Beirut)?$/,
  ar: /^[٠-٩]{1,2} (كانون الثاني|شباط|آذار|نيسان|أيار|حزيران|تموز|آب|أيلول|تشرين الأول|تشرين الثاني|كانون الأول) [٠-٩]{4}(، [٠-٩]{1,2}:[٠-٥][٠-٩] (ص|م) بتوقيت بيروت)?$/,
} as const;
const AMOUNT = { en: /^-?\d{1,3}(,\d{3})*\.\d{2}$/, ar: /^(\u061c-)?[٠-٩]{1,3}(٬[٠-٩]{3})*٫[٠-٩]{2}$/ } as const;

for (const { locale, theme } of PREFERENCES) {
  for (const { route, pending } of READING_ROUTES) {
    test(`${route || '/'} shows one date form and one money form in ${locale} (${theme})`, async ({ page, context, baseURL }) => {
      test.fixme(!!pending, PENDING_NOTE);
      await chooseTheme(context, baseURL!, theme);
      await openForReading(page, localePath(locale, route));
      const dates = await shownDates(page);
      expect(dates.filter(({ value, text }) => text !== formatDateTime(value, locale) && text !== formatDate(value, locale)), 'dates read as their own value in the shared Beirut form').toEqual([]);
      expect(dates.filter(({ text }) => !DATE[locale].test(text)), 'dates have the day, month and year, and a time only with the Beirut label').toEqual([]);
      const text = await readingText(page);
      expect(text.filter((run) => /\d{4}-\d{2}-\d{2}|\b(UTC|GMT)\b|غرينتش/.test(run)), 'no raw stamps or other clocks').toEqual([]);
      expect(text.filter((run) => /[0-9٠-٩]\s*(US)?\$|\$\s*[0-9٠-٩]|[0-9٠-٩]\s*دولار/.test(run)), 'amounts carry the USD code, never a symbol or a word').toEqual([]);
      const shown = await readingText(page, { isolated: true });
      const amounts = shown.flatMap((run) => [...run.matchAll(/(\S+)\s+USD\b/g)].map((match) => match[1].replace(/[()]/g, ''))).filter((amount) => /[0-9٠-٩]/.test(amount));
      expect(amounts.filter((amount) => !AMOUNT[locale].test(amount)), 'amounts have grouping, two decimals and the code after the number').toEqual([]);
    });
  }
}
