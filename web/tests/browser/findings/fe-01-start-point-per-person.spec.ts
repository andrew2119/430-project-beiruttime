import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-01: each person starts where they are. A guest on Watches first reads who
 * sells here and what the site does, then the four steps of buying, each opening
 * its part of Help, above the newest watches. A signed-in buyer does not see the
 * guest card, and My buying opens on what needs them now: reservations awaiting
 * payment, then live bids with their status, then unread notices.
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
  en: { intro: 'Who sells here', how: 'How buying works', steps: ['Find a watch', 'Reserve it or make an offer', 'Pay', 'Authentication and handover'], sections: ['Reservations', 'Active bids', 'Unread notices', 'Your results'], status: 'You are leading' },
  ar: { intro: 'من يبيع هنا', how: 'كيف يتم الشراء', steps: ['اعثر على ساعة', 'احجزها أو قدّم عرضاً', 'ادفع', 'التوثيق والتسليم'], sections: ['الحجوزات', 'المزايدات النشطة', 'إشعارات غير مقروءة', 'نتائج مزاداتك'], status: 'أنت المتصدر' },
} as const;
const HELP = ['buyer', 'auction', 'payments', 'authentication'];
const SOON = new Date(Date.now() + 36e5).toISOString();
const WORKSPACE = { version: 1, as_of: new Date().toISOString(), final_results_available: false,
  reservations: { state: 'available', next_cursor: null, items: [{ reservation_id: 'reservation-1', listing_id: 'listing-1', state: 'awaiting_payment', total_minor: 125000, currency: 'USD', revision: 1, expires_at: SOON, is_demo: true, next_action: { kind: 'review_reservation', href: '/checkout/reservation-1' }, payment_available: false, delivery_available: false }] },
  bids: { state: 'available', next_cursor: null, items: [{ auction_id: 'auction-1', listing_id: 'listing-2', status: 'leading', current_price_minor: 90000, currency: 'USD', revision: 1, ends_at: SOON, is_demo: true, next_action: { kind: 'view_auction', href: '/watches/listing-2' } }] } };

for (const row of ROWS) {
  const t = COPY[row.locale], label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  test(`a guest on Watches reads who sells here and how buying works above the watches (${label})`, async ({ page, context, baseURL }) => {
    await page.route(url => url.pathname === `${API}/identity/v1/accounts/refresh`, route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthorized', request_id: 'sample' } }) }));
    await open(page, context, baseURL, row, '/watches');
    const intro = page.getByRole('heading', { name: t.intro, exact: true });
    await expect(intro).toBeVisible();
    const steps = page.getByRole('navigation', { name: t.how, exact: true }).getByRole('link');
    await expect(steps).toHaveText([...t.steps]);
    for (const [index, section] of HELP.entries()) await expect(steps.nth(index)).toHaveAttribute('href', `/${row.locale}/help#help-${section}`);
    const results = await page.locator('#discovery-results:visible').boundingBox(), card = await intro.boundingBox();
    expect(card!.y).toBeLessThan(results!.y);
  });

  test(`a signed-in buyer skips the guest card and My buying leads with what needs them (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer']);
    await page.route(url => url.pathname === `${API}/communications/v1/buyer-workspace`, route => route.fulfill(json(WORKSPACE)));
    await page.route(url => url.pathname === `${API}/communications/v1/inbox`, route => route.fulfill(json({ items: [], unread_count: 0, total_count: 0, next_cursor: null })));
    await open(page, context, baseURL, row, '/buyer');
    const headings = page.locator('.bt-page-body h2');
    await expect(headings).toHaveText([...t.sections]);
    await expect(page.getByText(t.status, { exact: true })).toBeVisible();
    await page.goto(`/${row.locale}/watches`);
    // While the page streams in, a hidden second copy of the heading exists for a moment.
    await expect(page.locator('#discovery-results:visible')).toBeVisible();
    await expect(page.getByRole('heading', { name: t.intro, exact: true })).toHaveCount(0);
  });
}
