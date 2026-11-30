import { expect, test, type Page } from '@playwright/test';
import en from '../../../features/brand-options/en.json';
import ar from '../../../features/brand-options/ar.json';

/*
 * On a 390 px phone the four Personalize part tabs ran 444 px wide in a 318 px row:
 * the third label was cut at the edge and Finishing was out of view with no cue.
 * Each tab now carries one word, so the shared row fits its pictures over its labels.
 * On a phone the watch now sits above the form, so the test scrolls the row up before checking it.
 * The intro also used a long dash; it now uses a plain hyphen in English and a comma in Arabic.
 */

const api = '/api/web/v1';

/** A guest with no published brands: the part tabs still show; anything unlisted is an outage. */
async function serve(page: Page) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const answers: Record<string, unknown> = {
      [`${api}/catalog/v1/brand-options/brands`]: { items: [], next_after: null },
      [`${api}/identity/v2/businesses`]: { items: [], page: 1, page_size: 25, total: 0 },
    };
    const known = url.pathname in answers;
    const status = known ? 200 : url.pathname === `${api}/identity/v1/accounts/refresh` ? 401 : 503;
    const body = known ? answers[url.pathname] : { error: { code: status === 401 ? 'unauthorized' : 'unavailable', request_id: 'personalize-tabs' } };
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

for (const locale of ['en', 'ar'] as const) {
  const t = locale === 'ar' ? ar : en;
  for (const width of [390, 1440]) {
    test(`all four part tabs are in view without sideways scroll in ${locale} at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await serve(page);
      await page.goto(`/${locale}/customize`);
      const row = page.locator('.bo-categories .bt-segmented');
      await expect(row).toBeVisible();
      // On a phone the watch sits above the form, so the row starts below the first screen: bring it up, then check its fit.
      await row.scrollIntoViewIfNeeded();
      for (const label of [t.tabColor, t.tabMaterial, t.tabDial, t.tabFinishing])
        await expect(row.getByText(label, { exact: true })).toBeInViewport({ ratio: 1 });
      const fit = await row.evaluate(box => ({ overflow: box.scrollWidth > box.clientWidth + 1, page: document.documentElement.scrollWidth <= window.innerWidth + 1 }));
      expect(fit.overflow, 'the tab row does not scroll sideways').toBe(false);
      expect(fit.page, 'nothing runs off the side').toBe(true);
    });
  }

  test(`the Personalize intro has no long dash in ${locale}`, async ({ page }) => {
    await serve(page);
    await page.goto(`/${locale}/customize`);
    await expect(page.getByText(t.intro, { exact: true })).toBeVisible();
    expect(t.intro).not.toContain('\u2014');
    expect(t.sample).not.toContain('\u2014');
  });
}
