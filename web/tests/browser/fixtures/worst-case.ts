import type { BrowserContext, Page } from '@playwright/test';
import { IDENTIFIERS, NAMES, REVIEW_ENVIRONMENTS, TEXT } from '../../fixtures/worst-case';

/**
 * The shared worst-case data, for the browser suite.
 *
 * The values themselves live in tests/fixtures/worst-case.ts, the one source
 * the component reviews read too; this file only adds what a browser needs to
 * feed them to a real page. Each value is something a real person, listing or
 * import could produce, so a break it causes is a real break.
 *
 * A screen's worst-case test feeds these through the same boundary the screen's
 * ordinary data comes through (the answer to its own request), never by editing
 * markup or styles, and spreads them across rows the way real data mixes: row 1
 * the long name, row 2 the unbreakable address, row 3 the one-letter name.
 */
export * from '../../fixtures/worst-case';

/** The order worst-case text is spread across a list's first rows. */
export const WORST_ROWS = [NAMES.long, IDENTIFIERS.email, NAMES.oneLetter, NAMES.arabic, TEXT.unbroken, NAMES.emojiFirst, NAMES.mixed] as const;

/** Gives each row its worst-case text in the shared order, repeating it past the
 *  last value, and leaves every other field as the row had it. */
export function spreadWorstCase<Row>(rows: readonly Row[], apply: (row: Row, text: string, index: number) => Row): Row[] {
  return rows.map((row, index) => apply(row, WORST_ROWS[index % WORST_ROWS.length], index));
}

export type Locale = (typeof REVIEW_ENVIRONMENTS.locales)[number];
export type Theme = (typeof REVIEW_ENVIRONMENTS.themes)[number];

/** Every locale and theme a screen is read in, from the shared review matrix. */
export const PREFERENCES: readonly { locale: Locale; theme: Theme }[] = REVIEW_ENVIRONMENTS.locales.flatMap((locale) =>
  REVIEW_ENVIRONMENTS.themes.map((theme) => ({ locale, theme })),
);

/** Picks the theme the way the app's own switch keeps it: the `bt-theme` cookie. */
export async function chooseTheme(context: BrowserContext, baseURL: string, theme: Theme) {
  await context.addCookies([{ name: 'bt-theme', value: theme, url: baseURL, sameSite: 'Lax' }]);
}

/** A locale's address for a route: every page lives under its locale prefix. */
export const localePath = (locale: Locale, route = '') => `/${locale}${route}`;

/**
 * Answers a page's own request with worst-case data, at the boundary its
 * ordinary data comes through. `path` is matched against the request's
 * pathname exactly, so a neighbouring endpoint is never answered by mistake.
 */
export async function answerWith(page: Page, path: string, body: unknown, status = 200) {
  await page.route(
    (url) => url.pathname === path,
    (route) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }),
  );
}
