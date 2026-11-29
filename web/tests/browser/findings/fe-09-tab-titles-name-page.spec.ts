import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-09: a tab names the page it shows, '<page name> · Beirut Time', set on the
 * server so it is right before any script runs, and never the old slogan. A
 * watch page's tab names the watch once the watch title interface lands.
 */

/** Every row is read in both languages, both themes, on a desk and on a phone. */
const ROWS = (['en', 'ar'] as const).flatMap(locale => (['light', 'dark'] as const).flatMap(theme =>
  ([[1440, 900], [390, 844]] as const).map(([width, height]) => ({ locale, theme, width, height, phone: width < 800 }))));
type Row = (typeof ROWS)[number];
async function open(page: Page, context: BrowserContext, baseURL: string | undefined, row: Row, path: string) {
  await context.addCookies([{ name: 'bt-theme', value: row.theme, url: baseURL!, sameSite: 'Lax' }]);
  await page.setViewportSize({ width: row.width, height: row.height });
  await page.goto(`/${row.locale}${path}`);
}

const BRAND = { en: 'Beirut Time', ar: 'بيروت تايم' } as const;
const NAMED = {
  en: { '/watches': 'Watches', '/prices': 'Exact prices', '/buyer': 'My buying', '/settings': 'Settings' },
  ar: { '/watches': 'الساعات', '/prices': 'الأسعار الدقيقة', '/buyer': 'مشترياتي', '/settings': 'الإعدادات' },
} as const;

for (const row of ROWS) {
  for (const [path, name] of Object.entries(NAMED[row.locale])) {
    const label = `${path} ${row.locale} ${row.theme} ${row.width}x${row.height}`;
    test(`the tab reads the page name then the brand (${label})`, async ({ page, context, baseURL }) => {
      await open(page, context, baseURL, row, path);
      await expect(page).toHaveTitle(`${name} · ${BRAND[row.locale]}`);
      expect(await page.title()).not.toContain('Time well chosen');
    });
  }
  // The server's answer is the same in every theme and size, so it is read once per language.
  if (row.theme === 'light' && !row.phone) test(`the server sends the named title before any script runs (${row.locale})`, async ({ request }) => {
    const html = await (await request.get(`/${row.locale}/watches`)).text();
    expect(html).toContain(`<title>${NAMED[row.locale]['/watches']} · ${BRAND[row.locale]}</title>`);
  });
}
