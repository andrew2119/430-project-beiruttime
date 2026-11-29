import { expect, test } from '@playwright/test';
import { catalog, listing, openWatches, serveCatalog } from '../fixtures/catalog';
import { PHONE_WIDTH } from '../visual/at-rest';

/** The offers filter says what it finds: watches sold by offer only, with no fixed price. */
for (const locale of ['en', 'ar'] as const) {
  test(`the sale type filter names offer-only watches plainly (${locale})`, async ({ page }, info) => {
    test.skip(info.project.use.viewport!.width <= PHONE_WIDTH, 'the desktop row holds the sale type; the phone sheet is covered by fe-21');
    const asked: string[] = [];
    page.on('request', (request) => { const url = new URL(request.url()); if (url.pathname === catalog) asked.push(url.searchParams.get('sale_mode') ?? ''); });
    await serveCatalog(page, [listing(1, { sale_mode: 'offer', price: null })]);
    await openWatches(page, `/${locale}/watches?sale_mode=offer`);
    const label = locale === 'en' ? 'Offer only (no fixed price)' : 'بالعروض فقط (بلا سعر ثابت)';
    await expect(page.locator('.discovery-sort-row').getByText(label)).toBeVisible();
    expect(asked.at(-1)).toBe('offer');
  });
}
