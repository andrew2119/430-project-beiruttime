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

/** An auction card reads its auction: the live bid and time left, or when it starts, instead of a list price. */
for (const locale of ['en', 'ar'] as const) {
  test(`an auction card shows the current bid and the time left (${locale})`, async ({ page }) => {
    const now = Date.now();
    const snapshot = (status: string, extra: object = {}) => ({ state: 'available', snapshot: { auction_id: 'a', listing_id: 'l', revision: 1, last_sequence: 3, current_price: { amount: '5150.00', currency: 'USD' }, server_time: new Date(now).toISOString(), ends_at: new Date(now + 97 * 60000 + 20000).toISOString(), end_version: 1, status, bids: [], history_truncated: false, ...extra } });
    await serveCatalog(page, [listing(1, { sale_mode: 'auction', price: null }), listing(2, { sale_mode: 'auction', price: null })], {
      auction: (item) => item.id === 'watch-1' ? snapshot('open') : snapshot('scheduled', { starts_at: '2026-12-24T16:00:00Z' }),
    });
    await openAtRest(page, `/${locale}/watches`);
    const lines = page.locator('.discovery-listing .discovery-listing-line');
    if (locale === 'en') {
      await expect(lines.nth(0)).toHaveText(/^Live auction · current bid \$5,150\.00 · ends in 1 h 3[78] min$/);
      await expect(lines.nth(1)).toContainText('Auction starts');
      await expect(lines.nth(1)).toContainText('6:00');
    } else {
      await expect(lines.nth(0)).toContainText('مزاد مباشر');
      await expect(lines.nth(0)).toContainText('١ س');
    }
    await expect(page.locator('.discovery-listing .discovery-listing-price')).toHaveCount(0);
  });
}
