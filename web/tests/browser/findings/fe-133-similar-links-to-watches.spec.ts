import { expect, test } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import { shot } from '../visual/shot';

/**
 * The watch page lists same-brand alternatives with the rule it used, or says plainly that
 * there are none, and its "all watches from this brand" link opens Watches directly instead
 * of the retired search address. Census row F14.
 */
for (const screen of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`similar watches list the brand's others and link straight to Watches (${screen.width} wide)`, async ({ page }) => {
    await page.setViewportSize(screen);
    await serveCatalog(page, [1, 2, 3].map((n) => listing(n)));
    // Nothing may pass through the retired search address on the way.
    const retired: string[] = [];
    page.on('request', (request) => { if (/\/search(?:$|[/?])/.test(new URL(request.url()).pathname)) retired.push(request.url()); });
    await openWatches(page, '/en/watches/watch-1');
    const similar = page.getByRole('region', { name: 'Similar watches' });
    await expect(similar.getByText('Matching uses the same brand among the first available search results.')).toBeVisible();
    await expect(similar.getByRole('link', { name: /Steel diver [23]/ })).toHaveCount(2);
    await expect(similar.getByRole('link', { name: /Steel diver 1/ })).toHaveCount(0);
    const all = similar.getByRole('link', { name: 'See all watches from this brand' });
    await expect(all).toHaveAttribute('href', '/en/watches?brand=Atelier+Nord');
    await all.scrollIntoViewIfNeeded();
    await shot(page, `census-f14-similar-${screen.width}`);
    await all.click();
    await expect(page).toHaveURL(/\/en\/watches\?brand=Atelier\+Nord$/);
    await expect(page.locator('.discovery-listing').first()).toBeVisible();
    expect(retired).toEqual([]);
  });

  test(`a watch with no same-brand alternatives says so plainly (${screen.width} wide)`, async ({ page }) => {
    await page.setViewportSize(screen);
    await serveCatalog(page, [listing(1)]);
    await openWatches(page, '/en/watches/watch-1');
    const similar = page.getByRole('region', { name: 'Similar watches' });
    await expect(similar.getByText('No matching watches in the current results.')).toBeVisible();
    await similar.scrollIntoViewIfNeeded();
    await shot(page, `census-f14-similar-empty-${screen.width}`);
  });
}
