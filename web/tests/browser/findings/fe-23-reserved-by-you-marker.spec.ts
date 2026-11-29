import { expect, test, type Page } from '@playwright/test';
import { openAtRest } from '../visual/at-rest';

const catalog = '/api/web/v1/catalog/v1/discovery/watches';
type Listing = { id: string; sale_mode: string; demo: boolean; [field: string]: unknown };
const listing = (n: number, extra: Partial<Listing> = {}): Listing => ({
  id: `watch-${n}`, revision: 1, title: `Steel diver ${n}`, brand: 'Atelier Nord', model: `AN-${100 + n}`, location: 'Beirut',
  price: { amount: '4200.00', currency: 'USD' }, sale_mode: 'fixed', sale_state: 'available', thumbnail: null,
  published_at: '2026-11-01T10:00:00Z', ends_at: null, demo: false, ...extra,
});
/** Answers the catalog's own requests: the list, each watch's record and each auction. */
async function serveCatalog(page: Page, items: Listing[], more: { detail?: (item: Listing) => object; auction?: (item: Listing) => object; list?: (url: URL) => { status: number; body: object } | null } = {}) {
  await page.route((url) => url.pathname === catalog || url.pathname.startsWith(`${catalog}/`), (route) => {
    const url = new URL(route.request().url());
    const send = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === catalog) {
      const answer = more.list?.(url);
      return answer ? send(answer.body, answer.status) : send({ items, next_cursor: null, total: items.length, server_time: new Date().toISOString() });
    }
    const [id, part] = url.pathname.slice(catalog.length + 1).split('/').map(decodeURIComponent);
    const item = items.find((entry) => entry.id === id);
    if (!item) return send({ error: { code: 'not_found', request_id: 'test' } }, 404);
    if (part === 'auction') return send(more.auction?.(item) ?? { state: 'not_started', snapshot: null });
    if (part) return route.fallback();
    return send({
      ...item, description: '', condition: 'Very good', included_items: [], modified: false, modified_parts: [], photos: [],
      seller: { display_name: 'Hamra Time House', kind: 'dealer', completed_sales: 4, joined_at: null },
      assurance: { kind: 'private_inspection', status: 'pending' }, ...more.detail?.(item),
    });
  });
}

/** A signed-in buyer sees their own hold on the card, with the Beirut deadline and the way to pay. */
const identity = '/api/web/v1/identity/v1/accounts';
async function signInBuyer(page: Page) {
  const principal = { actor: { subject_id: 'buyer-1', session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] };
  const session = { access_token: 'browser-test-only', token_type: 'Bearer', expires_in: 3600, account: { id: 'buyer-1', email: 'buyer@example.invalid', display_name: 'Sample buyer' }, principal, access_fingerprint: 'buyer-test' };
  await page.route((url) => url.pathname === `${identity}/refresh`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(session) }));
  await page.route((url) => url.pathname === `${identity}/me`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(session.account) }));
  await page.route((url) => url.pathname === '/api/web/v1/communications/v1/buyer-workspace', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
    reservations: { state: 'available', next_cursor: null, items: [{ reservation_id: 'hold 1', listing_id: 'watch-2', state: 'awaiting_payment', total_minor: 420000, currency: 'USD', expires_at: '2026-12-24T16:00:00Z', is_demo: false }] },
  }) }));
}
for (const locale of ['en', 'ar'] as const) {
  test(`a card the buyer holds says so and links to payment (${locale})`, async ({ page }) => {
    await signInBuyer(page);
    await serveCatalog(page, [listing(1), listing(2)]);
    await openAtRest(page, `/${locale}/watches`);
    const held = page.locator('.discovery-listing').nth(1).locator('.discovery-listing-foot a');
    await expect(held).toHaveAttribute('href', `/${locale}/checkout/hold%201`);
    await expect(held).toContainText(locale === 'en' ? 'Reserved by you · pay by' : 'محجوزة لك');
    await expect(held).toContainText(locale === 'en' ? '(Beirut)' : 'بتوقيت بيروت');
    await expect(page.locator('.discovery-listing').nth(0).locator('.discovery-listing-foot a')).toHaveCount(0);
  });
}
test('a signed-out visitor sees no hold marker', async ({ page }) => {
  await serveCatalog(page, [listing(1), listing(2)]);
  await openAtRest(page, '/en/watches');
  await expect(page.locator('.discovery-listing-foot a')).toHaveCount(0);
  await expect(page.locator('.discovery-reserved')).toHaveCount(0);
});
