import { expect, test, type Page } from '@playwright/test';

/**
 * The seller page says who the seller is, shows what they have on sale and claims no
 * sales it does not have. On a phone it keeps its title and stays on screen.
 */

const COPY = {
  en: { title: 'Seller profile', since: 'On Beirut Time since', stock: 'Watches on sale now', history: 'No completed sales yet.',
    hidden: 'This seller has no public page', browse: 'Browse watches', retry: 'Try again', failed: 'We could not load this seller' },
  ar: { title: 'صفحة البائع', since: 'على بيروت تايم منذ', stock: 'ساعات معروضة الآن', history: 'لا توجد مبيعات مكتملة بعد.',
    hidden: 'لا توجد صفحة عامة لهذا البائع', browse: 'تصفّح الساعات', retry: 'حاول مجدداً', failed: 'تعذّر تحميل صفحة هذا البائع' },
} as const;
const NARROW = [320, 360, 430] as const;

const api = '/api/web/v1';
const DEALER = '8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b';
const NAME = 'Cedar Watches';

const watch = (id: string, brand: string, model: string, title: string, amount: string, image: string) => ({
  id, revision: 1, title, brand, model, location: 'Beirut', sale_mode: 'fixed', sale_state: 'available', price: { amount, currency: 'USD' },
  thumbnail: { id: `${id}-photo`, url: `/demo/watches/${image}`, alt: title }, published_at: '2026-01-01T00:00:00Z', ends_at: null, demo: false,
});
const ITEMS = [
  watch('one', 'Seiko', '5 Automatic', 'Seiko 5 Automatic', '180.00', 'seiko-5.jpg'),
  watch('two', 'Seiko', '21 Jewels', 'Seiko Automatic 21 Jewels', '240.00', 'seiko-automatic-21-jewels.jpg'),
  watch('three', 'Omega', 'Speedmaster X-33', 'Omega Speedmaster X-33', '3900.00', 'omega-x33-mars.jpg'),
];

/** The shapes the identity and discovery services answer with. */
async function serve(page: Page, seller: 200 | 403 | 503) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const profile = url.pathname === `${api}/identity/v1/public-profiles/${DEALER}`;
    const stock = url.pathname === `${api}/catalog/v1/discovery/watches` && url.searchParams.get('seller_id') === DEALER;
    if (url.pathname === `${api}/orders/v1/sellers/${DEALER}/completed-sales`) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ simulated: true, items: [] }) });
    const status = profile ? seller : stock ? 200 : url.pathname === `${api}/identity/v1/accounts/refresh` ? 401 : 503;
    const body = profile && seller === 200 ? {
      schema_version: 'public-profile.v1', subject_id: DEALER, operation_id: url.searchParams.get('operation_id'), revision: 1, state: 'ready',
      identity: { name: NAME, city: null, kind: 'dealer', member_since: '2026-01-01T00:00:00Z', verification: 'dealer_business_verified', logo: null, banner: null },
      sales: { state: 'unavailable', released_count: null },
      reviews: { state: 'unavailable', distribution: null },
      listings: { state: 'unavailable', page: 1, page_size: 20, total: null, items: [] },
    } : stock ? { items: ITEMS, next_cursor: null, server_time: '2026-01-02T00:00:00Z' }
      : { error: { code: status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : 'unavailable', request_id: 'seller-page' } };
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth
  && [...document.querySelectorAll('main')].every(node => node.scrollWidth <= node.clientWidth + 1));

for (const locale of ['en', 'ar'] as const) {
  const t = COPY[locale];

  test(`the seller page shows who sells and what is on sale, in ${locale}`, async ({ page }, testInfo) => {
    const crashes: string[] = [];
    page.on('pageerror', error => crashes.push(error.message));
    page.on('console', message => { if (message.type() === 'error' && /React error #|Maximum update depth/.test(message.text())) crashes.push(message.text()); });
    await serve(page, 200);
    await page.goto(`/${locale}/sellers/${DEALER}`);

    await expect(page.getByRole('heading', { name: NAME, exact: true })).toBeVisible();
    await expect(page.getByText(t.since)).toBeVisible();
    await expect(page.getByRole('heading', { name: t.stock, exact: true })).toBeVisible();
    await expect(page.locator('.discovery-listing')).toHaveCount(ITEMS.length);
    await expect(page.locator('.discovery-listing-link').first()).toHaveAttribute('href', `/${locale}/watches/one`);
    await expect(page.getByText(t.history)).toHaveCount(1);
    await page.locator('.discovery-listing img').last().scrollIntoViewIfNeeded();
    await expect(page.locator('.discovery-photo[data-photo-state="ready"]')).toHaveCount(ITEMS.length);
    await page.locator('main').evaluate(node => node.scrollTo(0, 0));
    expect(await fits(page)).toBe(true);
    const shot = (name: string) => page.screenshot({ path: `test-results/shots/${testInfo.project.name}/seller-page-${name}-${locale}.png`, animations: 'disabled' });
    await shot('top');
    await page.getByText(t.history).scrollIntoViewIfNeeded();
    await shot('foot');
    expect(crashes).toEqual([]);
  });

  test(`a hidden seller and a failed read each offer a way on, in ${locale}`, async ({ page }, testInfo) => {
    await serve(page, 403);
    await page.goto(`/${locale}/sellers/${DEALER}`);
    await expect(page.getByRole('heading', { name: t.hidden })).toBeVisible();
    await expect(page.getByRole('link', { name: t.browse, exact: true })).toHaveAttribute('href', `/${locale}/watches`);
    await expect(page.locator('.discovery-listing')).toHaveCount(0);
    await page.screenshot({ path: `test-results/shots/${testInfo.project.name}/seller-page-hidden-${locale}.png`, animations: 'disabled' });
    await page.unrouteAll();
    await serve(page, 503);
    await page.reload();
    await expect(page.getByRole('heading', { name: t.failed })).toBeVisible();
    await expect(page.getByRole('button', { name: t.retry, exact: true })).toBeVisible();
    await page.screenshot({ path: `test-results/shots/${testInfo.project.name}/seller-page-failed-${locale}.png`, animations: 'disabled' });
  });

  for (const width of NARROW) {
    test(`the seller page keeps its title and stays on screen at ${width} wide, in ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await serve(page, 200);
      await page.goto(`/${locale}/sellers/${DEALER}`);
      await expect(page.getByRole('heading', { name: NAME, exact: true })).toBeVisible();
      const title = page.locator('#page-title');
      await expect(title).toHaveText(t.title);
      await expect(title).toBeInViewport({ ratio: 0.99 });
      // The whole title is drawn: its box is as wide as its words.
      expect(await title.evaluate(node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      expect(await fits(page)).toBe(true);
    });
  }
}
