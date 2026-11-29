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

/** The first screen: a phone gets one Refine control, a desktop a folded row; only the first row of photos loads at once. */
const photo = (n: number) => ({ id: `p${n}`, url: n % 2 ? '/demo/watches/seiko-5.jpg' : '/demo/watches/review-portrait.svg', alt: `Watch ${n}`, alt_ar: null, credit: null });
const interimImageCeiling = 400 * 1024;
for (const locale of ['en', 'ar'] as const) {
  test(`the first screen holds the search and one way to refine it (${locale})`, async ({ page }, info) => {
    await serveCatalog(page, Array.from({ length: 12 }, (_, i) => listing(i + 1, { thumbnail: photo(i + 1) })));
    await openAtRest(page, `/${locale}/watches`);
    const phone = info.project.use.viewport!.width <= PHONE_WIDTH;
    const refine = page.getByRole('button', { name: locale === 'en' ? 'Refine your search' : 'تخصيص البحث' });
    if (phone) {
      await expect(refine).toBeVisible();
      await expect(page.locator('.discovery-sort-row')).toBeHidden();
      await refine.click();
      const sheet = page.getByRole('dialog', { name: locale === 'en' ? 'Refine your search' : 'تخصيص البحث' });
      await expect(sheet.getByRole('button', { name: locale === 'en' ? 'Show watches' : 'اعرض الساعات' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(refine).toBeFocused();
    } else {
      await expect(refine).toBeHidden();
      await expect(page.locator('.discovery-sort-row')).toBeVisible();
    }
    await expect(page.locator('.discovery-listing').first()).toBeInViewport();
  });
}
test('only the first row of photos loads at once, each within the interim ceiling', async ({ page }) => {
  const sizes = new Map<string, number>();
  page.on('response', async (response) => { const url = new URL(response.url()); if (url.pathname.startsWith('/demo/watches/')) sizes.set(url.pathname, (await response.body()).byteLength); });
  await serveCatalog(page, Array.from({ length: 12 }, (_, i) => listing(i + 1, { thumbnail: photo(i + 1) })));
  await openAtRest(page, '/en/watches');
  const images = page.locator('.discovery-listing img');
  await expect(images.nth(0)).toHaveAttribute('loading', 'eager');
  await expect(images.nth(3)).toHaveAttribute('loading', 'eager');
  await expect(images.nth(4)).toHaveAttribute('loading', 'lazy');
  for (const [path, size] of sizes) expect(size, `${path} stays under the interim ceiling until card-width variants exist`).toBeLessThanOrEqual(interimImageCeiling);
});
