import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-11: moving to another page from the navigation puts focus on the new
 * page's heading, without a full page load, on a desk and from the phone menu.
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
/** The navigation the reader sees: the rail on a desk, the opened menu on a phone. */
async function navigation(page: Page, row: Row) {
  if (!row.phone) return page.locator('.bt-shell-rail');
  await page.locator('.bt-shell-dock-menu').click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  return drawer;
}

const HELP = { en: 'Help', ar: 'المساعدة' } as const;

for (const row of ROWS) {
  const label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  test(`going to Help from the navigation focuses its heading (${label})`, async ({ page, context, baseURL }) => {
    await open(page, context, baseURL, row, '/watches');
    const documents: string[] = [];
    page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url()); });
    await (await navigation(page, row)).getByRole('link', { name: HELP[row.locale], exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${row.locale}/help$`));
    await expect(page.locator('main h1')).toBeFocused();
    expect(documents).toEqual([]);
  });
}
