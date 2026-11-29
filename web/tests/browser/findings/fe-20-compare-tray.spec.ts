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

/** Chosen watches gather in a tray; the tray opens them side by side and gives focus back on close. */
test('the compare tray counts, caps at three and opens a side-by-side table', async ({ page }) => {
  await serveCatalog(page, [1, 2, 3, 4].map((n) => listing(n)));
  await openAtRest(page, '/en/watches');
  const boxes = page.locator('.discovery-listing').getByRole('checkbox');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  const tray = page.locator('.discovery-compare-tray');
  await expect(tray).toContainText('2 of 3 selected');
  await boxes.nth(2).check();
  await expect(boxes.nth(3)).toBeDisabled();
  const open = tray.getByRole('button', { name: 'Compare' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Watches side by side' });
  await expect(dialog.getByRole('columnheader')).toHaveCount(4);
  for (const row of ['Price', 'Year', 'Reference', 'Condition', 'Documents', 'Seller']) await expect(dialog.getByRole('rowheader', { name: row })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'Dealer · Hamra Time House' }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await tray.getByRole('button', { name: 'Clear' }).click();
  await expect(tray).toHaveCount(0);
});
test('the compare tray reads right to left in Arabic', async ({ page }) => {
  await serveCatalog(page, [1, 2].map((n) => listing(n)));
  await openAtRest(page, '/ar/watches');
  const boxes = page.locator('.discovery-listing').getByRole('checkbox');
  await boxes.nth(0).check();
  await expect(page.locator('.discovery-compare-tray')).toContainText('١ من ٣ محددة');
  await expect(page.locator('.discovery-compare-tray')).toHaveCSS('direction', 'rtl');
});
