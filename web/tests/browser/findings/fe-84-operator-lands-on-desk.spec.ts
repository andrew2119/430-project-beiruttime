import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-84 and the start points: each person lands on their own page after signing
 * in when no page was asked for. An operator lands on the operations desk with
 * Operations first in the sidebar, a buyer on My buying, and a seller or
 * business member on their selling workspace. A page that was asked for wins.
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

const LANDINGS = [
  { who: 'an operator', roles: ['operator'], grants: [], path: '/operations/dashboard' },
  { who: 'a buyer', roles: ['buyer'], grants: [], path: '/buyer' },
  { who: 'a private seller', roles: ['buyer', 'private_seller'], grants: [], path: '/seller/dashboard' },
  { who: 'a dealer', roles: ['buyer', 'dealer'], grants: [{ organization_id: 'business-1', roles: ['dealer'], permissions: [] }], path: '/seller/dashboard' },
];

/** The account service's own addresses answer as a visitor until the form is sent. Set before the page opens. */
async function answerSignIn(page: Page, roles: string[], grants: Grant[]) {
  let signedIn = false;
  await page.route(url => url.pathname === `${API}/identity/v1/accounts/refresh`, route => route.fulfill(signedIn ? json(sessionFor(roles, grants)) : json({ error: { code: 'unauthorized', request_id: 'sample' } }, 401)));
  await page.route(url => url.pathname === `${API}/identity/v1/accounts/login`, route => { signedIn = true; return route.fulfill(json(sessionFor(roles, grants))); });
}
/** Signs in through the real form, once the page knows the reader is a visitor:
 * finishing the session check redraws the form and empties anything typed before. */
async function signInThroughForm(page: Page) {
  await expect(page.locator('form.account-form')).toBeVisible();
  await expect(page.locator('.account-stack [role="status"]')).toHaveCount(0);
  await page.locator('input[name="email"]').fill('reader@example.test');
  await page.locator('input[name="password"]').fill('a-long-sample-passphrase');
  await page.locator('form.account-form button[type="submit"]').click();
}

for (const row of ROWS) {
  const label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  for (const landing of LANDINGS) {
    test(`${landing.who} lands on their own page after signing in (${label})`, async ({ page, context, baseURL }) => {
      await answerSignIn(page, landing.roles, landing.grants);
      await open(page, context, baseURL, row, '/account');
      await signInThroughForm(page);
      await expect(page).toHaveURL(new RegExp(`/${row.locale}${landing.path}$`));
    });
  }
  test(`an operator's sidebar puts Operations first (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['operator']);
    await open(page, context, baseURL, row, '/operations/dashboard');
    const nav = await navigation(page, row);
    await expect(nav.locator('[data-group]').first()).toHaveAttribute('data-group', 'operator');
  });
  test(`a page that was asked for wins over the landing page (${label})`, async ({ page, context, baseURL }) => {
    await answerSignIn(page, ['operator'], []);
    await open(page, context, baseURL, row, `/account?next=${encodeURIComponent('/watches')}`);
    await signInThroughForm(page);
    await expect(page).toHaveURL(new RegExp(`/${row.locale}/watches$`));
  });
}
