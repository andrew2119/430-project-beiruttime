import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * A1: the seller workspace shows the person's unread notices, newest first, with
 * the unread count and a way to Inbox; with none it says there are no new notices.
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
  en: { title: 'Unread notices', none: 'No new notices', open: 'Open Inbox', newer: 'Another buyer has outbid you', older: 'Your exact fee preview is ready' },
  ar: { title: 'إشعارات غير مقروءة', none: 'لا إشعارات جديدة', open: 'افتح الصندوق', newer: 'قدّم مشترٍ آخر مزايدة أعلى', older: 'معاينة رسومك الدقيقة جاهزة' },
} as const;
const notice = (id: string, kind: string, minutesAgo: number) => ({ id, kind, resource_id: `resource-${id}`, resource_revision: 1,
  event_time: new Date(Date.now() - minutesAgo * 6e4).toISOString(), read_at: null, cleared_at: null, revision: 1, required: false, sample: true, destination: null });
const inbox = (items: ReturnType<typeof notice>[]) => ({ items, unread_count: items.length, total_count: items.length, next_cursor: null });

for (const row of ROWS) {
  const t = COPY[row.locale], count = `${new Intl.NumberFormat(row.locale === 'ar' ? 'ar-LB' : 'en-LB').format(2)} ${row.locale === 'ar' ? 'غير مقروء' : 'unread'}`, label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  test(`the seller workspace lists unread notices newest first with the count (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer', 'private_seller']);
    await page.route(url => url.pathname === `${API}/communications/v1/inbox`, route => route.fulfill(json(inbox([notice('older', 'quote_ready', 90), notice('newer', 'outbid', 5)]))));
    await open(page, context, baseURL, row, '/seller/dashboard');
    const card = page.locator('.buyer-notices');
    await expect(card.getByRole('heading', { name: t.title, exact: true })).toBeVisible();
    await expect(card.getByText(count, { exact: true })).toBeVisible();
    await expect(card.locator('.buyer-activity-row a')).toHaveText([t.newer, t.older]);
    await expect(card.getByRole('link', { name: t.open, exact: true })).toHaveAttribute('href', `/${row.locale}/inbox`);
  });

  test(`a notice opens the record its service names (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer', 'private_seller']);
    const openable = { ...notice('older', 'quote_ready', 90), destination: '/v1/inbox/older/destination' };
    await page.route(url => url.pathname === `${API}/communications/v1/inbox`, route => route.fulfill(json(inbox([openable as unknown as ReturnType<typeof notice>]))));
    await page.route(url => url.pathname === `${API}/communications/v1/inbox/older/destination`, route => route.fulfill(json({ url: '/prices?quote_id=resource-older', historical_revision: 1 })));
    await open(page, context, baseURL, row, '/seller/dashboard');
    await page.locator('.buyer-notices').getByRole('link', { name: t.older, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${row.locale}/prices\\?quote_id=resource-older$`));
  });

  test(`with nothing unread the seller workspace says so (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer', 'private_seller']);
    await page.route(url => url.pathname === `${API}/communications/v1/inbox`, route => route.fulfill(json(inbox([]))));
    await open(page, context, baseURL, row, '/seller/dashboard');
    await expect(page.locator('.buyer-notices').getByText(t.none, { exact: true })).toBeVisible();
  });
}
