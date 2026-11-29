import { expect, test } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import { PHONE_WIDTH } from '../visual/at-rest';

/** The first screen: a phone gets one Refine control, a desktop a folded row; only the first row of photos loads at once. */
const photo = (n: number) => ({ id: `p${n}`, url: n % 2 ? '/demo/watches/seiko-5.jpg' : '/demo/watches/review-portrait.svg', alt: `Watch ${n}`, alt_ar: null, credit: null });
const interimImageCeiling = 400 * 1024;
const screens = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
for (const locale of ['en', 'ar'] as const) for (const screen of screens) {
  test(`the first screen holds the search and one way to refine it (${locale}, ${screen.width} wide)`, async ({ page }) => {
    await page.setViewportSize(screen);
    await serveCatalog(page, Array.from({ length: 12 }, (_, i) => listing(i + 1, { thumbnail: photo(i + 1) })));
    await openWatches(page, `/${locale}/watches`);
    const phone = screen.width <= PHONE_WIDTH;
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
  // A bare public path is first sent to its language address, so the photo itself answers there.
  page.on('response', async (response) => { const photoPath = /^(?:\/(?:en|ar))?(\/demo\/watches\/.+)$/.exec(new URL(response.url()).pathname)?.[1]; if (photoPath && response.status() === 200) sizes.set(photoPath, (await response.body()).byteLength); });
  await serveCatalog(page, Array.from({ length: 12 }, (_, i) => listing(i + 1, { thumbnail: photo(i + 1) })));
  await openWatches(page, '/en/watches');
  const images = page.locator('.discovery-listing img');
  await expect(images.nth(0)).toHaveAttribute('loading', 'eager');
  await expect(images.nth(3)).toHaveAttribute('loading', 'eager');
  await expect(images.nth(4)).toHaveAttribute('loading', 'lazy');
  await expect.poll(() => sizes.size).toBeGreaterThan(0);
  for (const [path, size] of sizes) expect(size, `${path} stays under the interim ceiling until card-width variants exist`).toBeLessThanOrEqual(interimImageCeiling);
});
