import { expect, test, type Page } from '@playwright/test';
import { PHONE_WIDTH, openAtRest } from '../visual/at-rest';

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

/** The offers filter says what it finds: watches sold by offer only, with no fixed price. */
for (const locale of ['en', 'ar'] as const) {
  test(`the sale type filter names offer-only watches plainly (${locale})`, async ({ page }, info) => {
    test.skip(info.project.use.viewport!.width <= PHONE_WIDTH, 'the desktop row holds the sale type; the phone sheet is covered by fe-21');
    const asked: string[] = [];
    page.on('request', (request) => { const url = new URL(request.url()); if (url.pathname === catalog) asked.push(url.searchParams.get('sale_mode') ?? ''); });
    await serveCatalog(page, [listing(1, { sale_mode: 'offer', price: null })]);
    await openAtRest(page, `/${locale}/watches?sale_mode=offer`);
    const label = locale === 'en' ? 'Offer only (no fixed price)' : 'بالعروض فقط (بلا سعر ثابت)';
    await expect(page.locator('.discovery-sort-row').getByText(label)).toBeVisible();
    expect(asked.at(-1)).toBe('offer');
  });
}
