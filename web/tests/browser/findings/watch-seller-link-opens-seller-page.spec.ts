import { expect, test } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import { serveSellerPage } from '../fixtures/seller-page';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';
import { copy as follows } from '../../../features/seller-follows/copy';

/**
 * A shop's seller page is published under the business on some records and under the account that listed the watch
 * on others; the other address answers "This seller has no public page". The watch's link opens the one that exists,
 * named in the words every seller link on the site uses, at the bare seller address with nothing after it.
 */
const PERSON = '27fe364e-a31a-5e87-bd1b-5849dd4a217c', SHOP = '5a39864f-1ad9-5383-9a7b-d4f2e2425f0e';
const NAME = 'Hamra Time House';
const cases = [
  { name: 'a shop with its page under the business', file: 'under-business', seller: { id: PERSON, profile_id: SHOP, kind: 'dealer' }, published: SHOP, opens: SHOP },
  { name: 'a shop with its page under the listing person', file: 'under-person', seller: { id: PERSON, profile_id: SHOP, kind: 'dealer' }, published: PERSON, opens: PERSON },
  { name: 'a private seller', file: 'private', seller: { id: PERSON, profile_id: PERSON, kind: 'private' }, published: PERSON, opens: PERSON },
  { name: 'a private seller without a stated page', file: null, seller: { id: PERSON, kind: 'private' }, published: PERSON, opens: PERSON },
  { name: 'a brand', file: null, seller: { id: PERSON, profile_id: null, kind: 'brand' }, published: PERSON, opens: null },
  { name: 'a shop with no page under either id', file: null, seller: { id: PERSON, profile_id: SHOP, kind: 'dealer' }, published: 'neither', opens: null },
  { name: 'a shop without a stated page', file: null, seller: { id: PERSON, kind: 'dealer' }, published: PERSON, opens: null },
] as const;

for (const [locale, t] of [['en', en], ['ar', ar]] as const) {
  for (const [size, viewport] of [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]] as const) {
    for (const { name, file, seller, published, opens } of cases) {
      test(`the seller link on a watch from ${name} (${locale}, ${size})`, async ({ page }, info) => {
        await page.setViewportSize(viewport);
        await serveCatalog(page, [listing(1)], { detail: () => ({ seller: { ...seller, display_name: NAME, completed_sales: 4, joined_at: null } }) });
        await serveSellerPage(page, published, NAME, seller.kind);
        await openWatches(page, `/${locale}/watches/watch-1`);
        const panel = page.getByRole('region', { name: t.seller });
        await expect(panel.getByRole('heading', { level: 3 }).first()).toBeVisible();
        // "No link" is only an answer once the page checks have come back.
        await page.waitForLoadState('networkidle');
        const link = panel.getByRole('link', { name: t.seeSeller });
        if (!opens) return expect(link).toHaveCount(0);
        await expect(link).toHaveAttribute('href', `/${locale}/sellers/${opens}`);
        await expect(link).toHaveText(follows[locale].view);
        if (!file) return;
        await link.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `test-results/shots/${info.project.name}/seller-link-${file}-watch-${locale}-${size}.png` });
        await link.click();
        await expect(page).toHaveURL(new RegExp(`/${locale}/sellers/${opens}`));
        if (seller.kind === 'dealer') await expect(page.locator('#main-content').getByText(NAME).first()).toBeVisible();
        // The seller page settles its read before this check, so an address it rewrote would show here.
        await page.waitForLoadState('networkidle');
        const address = new URL(page.url());
        expect(`${address.pathname}${address.search}`, 'the seller address carries nothing after it').toBe(`/${locale}/sellers/${opens}`);
        await page.screenshot({ path: `test-results/shots/${info.project.name}/seller-link-${file}-page-${locale}-${size}.png`, fullPage: true });
      });
    }
  }
}

/**
 * Regression: a guest's watch page from a shop whose business record has no public page asked Identity for that
 * business profile and got a 403, a refused read on a page that works. The page now asks one question that always
 * answers, so no seller-page read is refused.
 */
for (const locale of ['en', 'ar'] as const) {
  test(`a guest watch page asks no seller-page question that is refused (${locale})`, async ({ page }) => {
    const refused: string[] = [];
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith('/api/web/v1/identity/v1/public-') && response.status() >= 400) refused.push(`${response.status()} ${url.pathname}`);
    });
    await serveCatalog(page, [listing(1)], { detail: () => ({ seller: { id: PERSON, profile_id: SHOP, kind: 'dealer', display_name: NAME, completed_sales: 4, joined_at: null } }) });
    await serveSellerPage(page, PERSON, NAME, 'dealer');
    await openWatches(page, `/${locale}/watches/watch-1`);
    const panel = page.getByRole('region', { name: (locale === 'en' ? en : ar).seller });
    await expect(panel.getByRole('link', { name: (locale === 'en' ? en : ar).seeSeller })).toHaveAttribute('href', `/${locale}/sellers/${PERSON}`);
    await page.waitForLoadState('networkidle');
    expect(refused).toEqual([]);
  });
}
