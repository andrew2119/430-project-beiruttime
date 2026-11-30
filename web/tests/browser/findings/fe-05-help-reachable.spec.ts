import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-05: Help is always one step away. It sits in the sidebar and the phone
 * menu, the watch steps and the sign-in wall on Exact prices point into it, and
 * every link opens Help at its own section. Exact prices carries its link for a
 * signed-in reader; the buy box and the auction rules carry theirs once their
 * data is on screen.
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

const COPY = { en: { help: 'Help', buying: 'How buying works', fees: 'Exact watch fees and refunds' }, ar: { help: 'المساعدة', buying: 'كيف يتم الشراء', fees: 'رسوم الساعة والمبالغ المستردة بدقة' } } as const;
const SECTIONS = ['buyer', 'fees', 'payments', 'auction', 'authentication'];

for (const row of ROWS) {
  const t = COPY[row.locale], label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  test(`Help is in the navigation and opens the Help page (${label})`, async ({ page, context, baseURL }) => {
    await open(page, context, baseURL, row, '/watches');
    const link = (await navigation(page, row)).getByRole('link', { name: t.help, exact: true });
    await expect(link).toHaveAttribute('href', `/${row.locale}/help`);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/${row.locale}/help$`));
    for (const section of SECTIONS) await expect(page.locator(`#help-${section}`)).toHaveCount(1);
  });

  test(`a step on Watches opens Help at its own section (${label})`, async ({ page, context, baseURL }) => {
    await page.route(url => url.pathname.endsWith('/identity/v1/accounts/refresh'), route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthorized', request_id: 'sample' } }) }));
    await open(page, context, baseURL, row, '/watches');
    await page.getByRole('navigation', { name: t.buying, exact: true }).getByRole('link').first().click();
    await expect(page).toHaveURL(new RegExp(`/${row.locale}/help#help-buyer$`));
    await expect(page.locator('#help-buyer')).toBeInViewport();
  });

  test(`the Exact prices sign-in wall says where buying is explained (${label})`, async ({ page, context, baseURL }) => {
    await page.route(url => url.pathname.endsWith('/identity/v1/accounts/refresh'), route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthorized', request_id: 'sample' } }) }));
    await open(page, context, baseURL, row, '/prices');
    await expect(page.getByRole('link', { name: t.buying, exact: true })).toHaveAttribute('href', `/${row.locale}/help#help-buyer`);
  });

  test(`Exact prices says how fees work before any quote is chosen (${label})`, async ({ page, context, baseURL }) => {
    await page.route(url => url.pathname.endsWith('/identity/v1/accounts/refresh'), route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      access_token: 'sample-token', token_type: 'Bearer', expires_in: 900, account: { id: 'account-1', email: 'reader@example.test', display_name: 'Sample Reader' },
      principal: { actor: { subject_id: 'account-1', session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] },
      access_fingerprint: 'fingerprint-1' }) }));
    await open(page, context, baseURL, row, '/prices');
    await expect(page.getByRole('link', { name: t.fees, exact: true })).toHaveAttribute('href', `/${row.locale}/help#help-fees`);
  });
}
