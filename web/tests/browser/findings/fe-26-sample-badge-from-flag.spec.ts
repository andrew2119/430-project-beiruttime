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

/** The sample badge follows the listing's own flag, on the card and on the watch page, and nowhere else. */
for (const locale of ['en', 'ar'] as const) {
  test(`only a flagged listing carries the sample badge (${locale})`, async ({ page }) => {
    const sample = locale === 'en' ? 'Sample listing' : 'إعلان تجريبي';
    await serveCatalog(page, [listing(1, { demo: true }), listing(2, { title: 'Sample dial chronograph' })]);
    await openAtRest(page, `/${locale}/watches`);
    const cards = page.locator('.discovery-listing');
    await expect(cards.nth(0).getByText(sample, { exact: true })).toBeVisible();
    await expect(cards.nth(1).getByText(sample, { exact: true })).toHaveCount(0);
    await openAtRest(page, `/${locale}/watches/watch-1`);
    await expect(page.locator('.discovery-header-tags').getByText(sample, { exact: true })).toBeVisible();
    await openAtRest(page, `/${locale}/watches/watch-2`);
    await expect(page.locator('.discovery-header-tags').getByText(sample, { exact: true })).toHaveCount(0);
  });
}
