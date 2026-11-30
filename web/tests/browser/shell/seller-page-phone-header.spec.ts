import { expect, test } from '@playwright/test';

/**
 * On a phone the seller page keeps its title and stays on screen. Its three worded
 * buttons once shared the title's row: the title was crushed to nothing and the Arabic
 * page fell to the error screen while the header kept re-measuring itself.
 */

const COPY = {
  en: { title: 'Seller profile', buttons: ['Try again', 'Previous page', 'Next page'] },
  ar: { title: 'صفحة البائع', buttons: ['حاول مجدداً', 'الصفحة السابقة', 'الصفحة التالية'] },
} as const;
const WIDTHS = [320, 360, 390, 430] as const;

const api = '/api/web/v1';
const DEALER = '8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b';
const NAME = 'Sample Dealer';

for (const locale of ['en', 'ar'] as const) {
  const t = COPY[locale];
  for (const width of WIDTHS) {
    test(`the seller page keeps its title and buttons at ${width} wide, in ${locale}`, async ({ page }, testInfo) => {
      const crashes: string[] = [];
      page.on('pageerror', error => crashes.push(error.message));
      page.on('console', message => { if (message.type() === 'error' && /React error #|Maximum update depth/.test(message.text())) crashes.push(message.text()); });
      await page.setViewportSize({ width, height: 844 });
      await page.route('**/api/**', async route => {
        const url = new URL(route.request().url());
        const found = url.pathname === `${api}/identity/public-profiles/${DEALER}`;
        const status = found ? 200 : url.pathname === `${api}/identity/v1/accounts/refresh` ? 401 : 503;
        const body = found ? {
          schema_version: 'public-profile.v1', subject_id: DEALER, operation_id: url.searchParams.get('operation_id'), revision: 1, state: 'ready',
          identity: { name: NAME, city: 'Beirut', kind: 'dealer', member_since: '2026-01-01T00:00:00Z', verification: 'dealer_business_verified', logo: null, banner: null },
          sales: { state: 'ready', released_count: 0 },
          reviews: { state: 'ready', distribution: [0, 0, 0, 0, 0] },
          listings: { state: 'ready', page: 1, page_size: 20, total: 0, items: [] },
        } : { error: { code: status === 401 ? 'unauthorized' : 'unavailable', request_id: 'seller-header' } };
        await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      });
      await page.goto(`/${locale}/sellers/${DEALER}`);

      await expect(page.getByRole('heading', { name: NAME, exact: true })).toBeVisible();
      const title = page.locator('#page-title');
      await expect(title).toHaveText(t.title);
      await expect(title).toBeInViewport({ ratio: 0.99 });
      // The whole title is drawn: its box is as wide as its words.
      expect(await title.evaluate(node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      for (const name of t.buttons) {
        const button = page.locator('header').getByRole('button', { name, exact: true });
        await expect(button).toBeInViewport({ ratio: 0.99 });
      }
      await page.screenshot({ path: `test-results/shots/${testInfo.project.name}/seller-page-header-${locale}-${width}.png`, animations: 'disabled' });
      expect(crashes).toEqual([]);
    });
  }
}
