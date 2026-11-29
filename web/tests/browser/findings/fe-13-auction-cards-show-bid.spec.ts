import { expect, test } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';
import { openAtRest } from '../visual/at-rest';

/** An auction card reads its auction: the live bid and time left, or when it starts, instead of a list price. */
for (const locale of ['en', 'ar'] as const) {
  test(`an auction card shows the current bid and the time left (${locale})`, async ({ page }) => {
    const now = Date.now();
    const snapshot = (status: string, extra: object = {}) => ({ state: 'available', snapshot: { auction_id: 'a', listing_id: 'watch-1', revision: 1, last_sequence: 3, current_price: { amount: '5150.00', currency: 'USD' }, server_time: new Date(now).toISOString(), ends_at: new Date(now + 97 * 60000 + 20000).toISOString(), end_version: 1, status, bids: [], history_truncated: false, ...extra } });
    await serveCatalog(page, [listing(1, { sale_mode: 'auction', price: null }), listing(2, { sale_mode: 'auction', price: null })], {
      auction: (item) => item.id === 'watch-1' ? snapshot('open') : snapshot('scheduled', { starts_at: '2026-12-24T16:00:00Z' }),
    });
    await openAtRest(page, `/${locale}/watches`);
    const lines = page.locator('.discovery-listing .discovery-listing-line');
    if (locale === 'en') {
      await expect(lines.nth(0)).toHaveText(/^Live auction · current bid 5,150\.00 USD · ends in 1 h 3[78] min$/);
      await expect(lines.nth(1)).toContainText('Auction starts');
      await expect(lines.nth(1)).toContainText('6:00');
    } else {
      await expect(lines.nth(0)).toContainText('مزاد مباشر');
      await expect(lines.nth(0)).toContainText('١ س');
    }
    await expect(page.locator('.discovery-listing .discovery-listing-price')).toHaveCount(0);
    // The watch page quotes the running auction once: its sale card points to the bidding below.
    await openAtRest(page, `/${locale}/watches/watch-1`);
    const below = page.locator('.discovery-sale a[href="#discovery-live-auction"]');
    await expect(below).toHaveText(locale === 'en' ? 'Live auction · see the bid below' : 'مزاد مباشر · اطّلع على المزايدة أدناه');
    await expect(page.locator('.discovery-sale')).not.toContainText(locale === 'en' ? 'current bid' : 'ينتهي خلال');
  });
}
