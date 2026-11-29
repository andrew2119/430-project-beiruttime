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

/** A filter the list cannot use is dropped and named once in plain words; the page never fails. */
for (const locale of ['en', 'ar'] as const) {
  test(`a linked filter the list cannot use is dropped with a plain notice (${locale})`, async ({ page }) => {
    await serveCatalog(page, [listing(1)]);
    await page.goto(`/${locale}/watches?sale_mode=offers&brand=Atelier`);
    await expect(page).toHaveURL(new RegExp(`/${locale}/watches\\?brand=Atelier$`));
    await expect(page.locator('.notice[role="status"]')).toHaveText(locale === 'en' ? 'That filter is not available, so this search shows watches without it.' : 'هذا الفلتر غير متاح، لذا يعرض هذا البحث الساعات من دونه.');
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
    await expect(page.locator('.discovery-listing')).toHaveCount(1);
  });
}
test('a filter the server refuses is taken out of the address and the search runs without it', async ({ page }) => {
  await serveCatalog(page, [listing(1)], {
    list: (url) => url.searchParams.has('location') ? { status: 422, body: { error: { code: 'validation_failed', request_id: 'test', details: { fields: [{ path: 'query.location', code: 'unsupported' }] } } } } : null,
  });
  await page.goto('/en/watches?location=Tripoli&brand=Atelier');
  await expect(page).toHaveURL(/\/en\/watches\?brand=Atelier$/);
  await expect(page.locator('.notice[role="status"]')).toBeVisible();
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
  await expect(page.locator('.discovery-listing')).toHaveCount(1);
});
