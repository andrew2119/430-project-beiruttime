import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-46: when My buying cannot load, the buyer gets one Try again, the support
 * reference to quote, and a way round to Reservations and Inbox, which hold the
 * same activity.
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

const COPY = {
  en: { retry: 'Try again', support: 'Support reference', reservations: 'Reservations', inbox: 'Inbox' },
  ar: { retry: 'حاول مجدداً', support: 'مرجع الدعم', reservations: 'الحجوزات', inbox: 'الصندوق' },
} as const;
const REFERENCE = 'request-sample-46';

for (const row of ROWS) {
  const t = COPY[row.locale], label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  test(`a failed My buying offers one retry, the reference and a way round (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer']);
    await page.route(url => url.pathname === `${API}/communications/v1/buyer-workspace`,
      route => route.fulfill(json({ error: { code: 'unavailable', request_id: REFERENCE } }, 503)));
    await open(page, context, baseURL, row, '/buyer');
    const body = page.locator('.bt-page-body');
    await expect(body.getByRole('button', { name: t.retry, exact: true })).toHaveCount(1, { timeout: 20_000 });
    await expect(body.getByText(t.support)).toBeVisible();
    await expect(body.locator('bdi', { hasText: REFERENCE })).toBeVisible();
    await expect(body.getByRole('link', { name: t.reservations, exact: true })).toHaveAttribute('href', `/${row.locale}/checkout`);
    await expect(body.getByRole('link', { name: t.inbox, exact: true })).toHaveAttribute('href', `/${row.locale}/inbox`);
  });

  test(`a later failed refresh leaves only the one retry (${label})`, async ({ page, context, baseURL }) => {
    let asked = 0;
    const empty = { state: 'available', next_cursor: null, items: [] };
    await signIn(page, ['buyer']);
    await page.route(url => url.pathname === `${API}/communications/v1/buyer-workspace`, route => route.fulfill(asked++ === 0
      ? json({ version: 1, as_of: new Date().toISOString(), final_results_available: false, reservations: empty, bids: empty })
      : json({ error: { code: 'unavailable', request_id: REFERENCE } }, 503)));
    await open(page, context, baseURL, row, '/buyer');
    const refresh = page.locator('.buyer-workspace').getByRole('button', { name: row.locale === 'ar' ? 'تحديث' : 'Refresh', exact: true });
    await refresh.click();
    await expect(page.locator('.bt-page-body').getByRole('button', { name: t.retry, exact: true })).toHaveCount(1, { timeout: 20_000 });
    await expect(refresh).toHaveCount(0);
  });
}
