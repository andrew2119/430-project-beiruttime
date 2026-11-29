import { expect, test } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';
import { openAtRest } from '../visual/at-rest';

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
