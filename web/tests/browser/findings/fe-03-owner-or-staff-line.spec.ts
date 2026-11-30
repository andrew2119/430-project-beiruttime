import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-03: a business member's sidebar says which business they work in, on the
 * line under their own name, in both reading directions. Whether they are the
 * owner or staff, and the owner-only change of colleagues, wait on the server's
 * membership answer; until then the line carries the business name alone.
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

for (const row of ROWS) {
  const label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  test(`the line under a member's name names their business (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer', 'brand'], [{ organization_id: 'business-1', roles: ['brand'], permissions: [] }]);
    await page.route(url => url.pathname === `${API}/identity/v1/businesses/business-1`, route => route.fulfill(json({ public_name: SHOP })));
    await open(page, context, baseURL, row, '/watches');
    const identity = (await navigation(page, row)).locator('.bt-profile-identity');
    await expect(identity.locator('.bt-profile-name')).toHaveText(NAME);
    await expect(identity.locator('bdi')).toHaveText(SHOP);
    const [person, business] = await Promise.all([identity.locator('.bt-profile-name').boundingBox(), identity.locator('bdi').boundingBox()]);
    expect(business!.y).toBeGreaterThan(person!.y);
  });

  test(`a person without a business keeps their email under their name (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer']);
    await open(page, context, baseURL, row, '/watches');
    const identity = (await navigation(page, row)).locator('.bt-profile-identity');
    await expect(identity).toContainText('reader@example.test');
    await expect(identity.locator('bdi')).toHaveCount(0);
  });
}
