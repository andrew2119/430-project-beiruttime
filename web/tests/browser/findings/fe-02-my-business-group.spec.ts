import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-02: a dealer or brand member works their shop from one 'My business' group
 * of six entries, headed by the business's own name, and the business workspace
 * opens on a '<business> - manage your shop' card. Until the server says who is
 * a member, a dealer or brand role stands for membership.
 */

/** Every row is read in both languages, both themes, on a desk and on a phone. */
const ROWS = (['en', 'ar'] as const).flatMap(locale => (['light', 'dark'] as const).flatMap(theme =>
  ([[1440, 900], [390, 844]] as const).map(([width, height]) => ({ locale, theme, width, height, phone: width < 800 }))));
type Row = (typeof ROWS)[number];
const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const API = '/api/web/v1';
const NAME = 'Sample Reader';
type Grant = { organization_id: string; roles: string[]; permissions: string[] };
function sessionFor(roles: string[], grants: Grant[] = []) {
  return { access_token: 'sample-token', token_type: 'Bearer', expires_in: 900,
    account: { id: 'account-1', email: 'reader@example.test', display_name: NAME },
    principal: { actor: { subject_id: 'account-1', session_id: 'session-1', organization_id: null }, roles, permissions: [],
      organizations: grants.map(grant => grant.organization_id), organization_grants: grants },
    access_fingerprint: 'fingerprint-1' };
}
/** A signed-in reader, answered at the session's own refresh. */
async function signIn(page: Page, roles: string[], grants: Grant[] = []) {
  await page.route(url => url.pathname === `${API}/identity/v1/accounts/refresh`, route => route.fulfill(json(sessionFor(roles, grants))));
}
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

const SHOP = 'Cedar Hours';
const COPY = {
  en: { rows: ['Overview', 'Stock', 'Colleagues', 'Workshop intake', 'Quotes', 'Inbox'], card: `${SHOP} - manage your shop` },
  ar: { rows: ['نظرة عامة', 'المخزون', 'الزملاء', 'استلام الورشة', 'عروض الأسعار', 'الصندوق'], card: `${SHOP} - أدر متجرك` },
} as const;

for (const row of ROWS) {
  const t = COPY[row.locale], label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  test(`a dealer's My business group is headed by the shop's name with six entries (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer', 'dealer'], [{ organization_id: 'business-1', roles: ['dealer'], permissions: [] }]);
    await page.route(url => url.pathname === `${API}/identity/v1/businesses/business-1`, route => route.fulfill(json({ public_name: SHOP })));
    await open(page, context, baseURL, row, '/watches');
    const group = (await navigation(page, row)).locator('[data-group="business"]');
    await expect(group.getByRole('heading')).toHaveText(SHOP);
    await expect(group.getByRole('link')).toHaveText([...t.rows]);
  });

  test(`the business workspace opens on the manage-your-shop card (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer', 'dealer'], [{ organization_id: 'business-1', roles: ['dealer'], permissions: [] }]);
    await page.route(url => url.pathname === `${API}/identity/v1/businesses/business-1`, route => route.fulfill(json({ public_name: SHOP })));
    await open(page, context, baseURL, row, '/seller/dashboard');
    await expect(page.locator('.le-manage-shop h2')).toHaveText(t.card);
    await expect(page.locator('.le-manage-shop').getByRole('link')).toHaveCount(5);
  });
}
