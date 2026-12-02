import { test, expect } from '@playwright/test';
import type { Photo, WatchDetail } from '@contracts/contracts-catalog/discovery';
import { answerWith, localePath } from '../fixtures/worst-case';

/**
 * The watch photo zoom is its own wide window, not the form window: up to 72rem
 * on a wide screen, the screen less 32px below that, and the screen less 24px at
 * 850px and under, in both reading directions.
 */

const WATCH_ID = 'zoom-measure';
const photo = (n: number): Photo => ({ id: `photo-${n}`, url: '/demo/watches/omega-x33-mars.jpg', alt: `Watch photo ${n}`, alt_ar: `صورة الساعة ${n}`, credit: null });
const watch: WatchDetail = {
  id: WATCH_ID, revision: 1, title: 'Steel chronograph', brand: 'Atelier', model: 'A-100', location: 'Beirut',
  price: { amount: '2400.00', currency: 'USD' }, sale_mode: 'fixed', sale_state: 'available', thumbnail: photo(1),
  published_at: '2026-11-01T10:00:00Z', ends_at: null, demo: true,
  description: 'A worn steel case.', condition: 'Good', included_items: ['box'], modified: false, modified_parts: [],
  photos: [photo(1), photo(2)], media_state: 'available', history_next_cursor: null, history_revision: 1, history: [],
  seller: { id: 'seller-1', city: 'Beirut', display_name: 'Seller', kind: 'private', completed_sales: 3, joined_at: '2025-01-01T00:00:00Z' },
  assurance: { kind: 'private_inspection', status: 'passed' },
};

/** The zoom width the discovery styles give at a viewport width. */
const expectedWidth = (viewport: number) => (viewport <= 850 ? viewport - 24 : Math.min(viewport - 32, 72 * 16));

for (const locale of ['en', 'ar'] as const) {
  test(`the watch photo zoom keeps its own wide size in ${locale}`, async ({ page }) => {
    // Every other read the page makes answers not found, so the measure never waits on a backend.
    await page.route('**/api/**', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not found"}' }));
    await answerWith(page, `/api/web/v1/catalog/v1/discovery/watches/${WATCH_ID}`, watch);
    await page.goto(localePath(locale, `/watches/${WATCH_ID}`));
    const photo = page.locator('.discovery-hero-photo');
    await expect(photo.locator('[data-photo-state]')).toHaveAttribute('data-photo-state', 'ready');
    await page.locator('.discovery-zoom-control button').click();
    const zoom = page.getByRole('dialog').and(page.locator('.discovery-zoom'));
    await expect(zoom).toBeVisible();
    await expect(zoom).toHaveAttribute('data-size', 'wide');
    await expect(zoom).toHaveAttribute('data-state', 'open');
    const measure = async () => {
      const viewport = await page.evaluate(() => window.innerWidth);
      await expect.poll(async () => Math.round((await zoom.boundingBox())!.width)).toBe(expectedWidth(viewport));
      // Centred: the gutter before the window equals the gutter after it, in either reading direction.
      await expect.poll(async () => {
        const box = (await zoom.boundingBox())!;
        return Math.abs(box.x - (viewport - box.x - box.width)) <= 1;
      }).toBe(true);
    };
    await measure();
    // The open window follows the screen down to a phone's width.
    await page.setViewportSize({ width: 390, height: 844 });
    await measure();
  });
}
