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

/** Each card names who sells the watch: a business by name and kind, a private seller unnamed. */
for (const locale of ['en', 'ar'] as const) {
  test(`a watch card names its seller (${locale})`, async ({ page }) => {
    const sellers = { 'watch-1': { kind: 'dealer', display_name: 'Hamra Time House' }, 'watch-2': { kind: 'private', display_name: 'Rami K.' }, 'watch-3': { kind: 'brand', display_name: 'Atelier Nord' } };
    await serveCatalog(page, [listing(1), listing(2), listing(3)], { detail: (item) => ({ seller: { ...sellers[item.id as keyof typeof sellers], completed_sales: null, joined_at: null } }) });
    await openAtRest(page, `/${locale}/watches`);
    if (locale === 'ar') await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const cards = page.locator('.discovery-listing');
    const lines = locale === 'en' ? ['Dealer · Hamra Time House', 'Private seller', 'Sold by the brand · Atelier Nord'] : ['تاجر · Hamra Time House', 'بائع خاص', 'تبيعها العلامة · Atelier Nord'];
    for (const [index, line] of lines.entries()) await expect(cards.nth(index).locator('.discovery-listing-seller')).toHaveText(line);
    await expect(cards.nth(1)).not.toContainText('Rami K.');
  });
}
