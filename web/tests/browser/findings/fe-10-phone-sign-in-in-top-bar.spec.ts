import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-10: on a phone the top bar always offers the account. A guest gets a Sign
 * in button that returns them to the page they were on; a signed-in person gets
 * their avatar, which opens their account. On a desk the same way in is the
 * profile at the foot of the sidebar.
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

const SIGN_IN = { en: 'Sign in', ar: 'دخول' } as const;

for (const row of ROWS) {
  const label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  test(`a guest can sign in from where they are (${label})`, async ({ page, context, baseURL }) => {
    await page.route(url => url.pathname === `${API}/identity/v1/accounts/refresh`, route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthorized', request_id: 'sample' } }) }));
    await open(page, context, baseURL, row, '/watches?sample=kept');
    if (!row.phone) { await expect(page.locator('.bt-shell-rail .bt-profile-identity')).toBeVisible(); return; }
    const button = page.locator('.bt-shell-topbar .bt-shell-topbar-account');
    await expect(button).toBeVisible();
    await expect(button).toHaveText(SIGN_IN[row.locale]);
    await expect(button).toHaveAttribute('href', `/${row.locale}/account?next=${encodeURIComponent('/watches?sample=kept')}`);
    const [box, bar] = await Promise.all([button.boundingBox(), page.locator('.bt-shell-topbar').boundingBox()]);
    expect(box!.y + box!.height).toBeLessThanOrEqual(bar!.y + bar!.height + 1);
  });

  test(`a signed-in person sees their avatar in the top bar (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer']);
    await open(page, context, baseURL, row, '/watches');
    if (!row.phone) { await expect(page.locator('.bt-shell-rail .bt-profile-name')).toHaveText(NAME); return; }
    const avatar = page.locator('.bt-shell-topbar .bt-shell-topbar-account');
    await expect(avatar).toHaveAttribute('aria-label', NAME);
    await expect(avatar).toHaveAttribute('href', `/${row.locale}/account`);
    await expect(avatar.locator('.bt-avatar')).toBeVisible();
  });
}
