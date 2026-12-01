import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { catalog, listing, serveCatalog } from '../fixtures/catalog';

/**
 * The second half of the fetched-ahead list check: what is already held on screen after the connection drops.
 * A card the list holds, the single watch page and its similar watches each say they wait for the connection,
 * instead of a busy line or loading frames that never resolve, and each fills by itself when the connection returns.
 */
// Real cards only: while a read waits, the list shows loading placeholders built from the same card.
const cards = '.discovery-grid:not([role="status"]) .discovery-listing';
const WORDS = {
  en: {
    watches: 'Watches',
    seller: 'The seller will show when the connection returns.',
    auction: 'The auction will show when the connection returns.',
    watch: 'This watch will show here when the connection returns.',
    similar: 'Similar watches will show here when the connection returns.',
    notOpen: 'Auction not open yet',
  },
  ar: {
    watches: 'الساعات',
    seller: 'سيظهر البائع عند عودة الاتصال.',
    auction: 'سيظهر المزاد عند عودة الاتصال.',
    watch: 'ستظهر هذه الساعة هنا عند عودة الاتصال.',
    similar: 'ستظهر الساعات المشابهة هنا عند عودة الاتصال.',
    notOpen: 'لم يُفتح المزاد بعد',
  },
} as const;
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;
const SELLER = 'Hamra Time House';

test.use({ serviceWorkers: 'allow' });

async function workerInCharge(page: Page) {
  await page.evaluate(async () => {
    const workers = navigator.serviceWorker; await workers.ready;
    if (!workers.controller) await new Promise<void>((resolve) => workers.addEventListener('controllerchange', () => resolve(), { once: true }));
  });
}
const fetchedAhead = (page: Page, path: string) => page.waitForResponse((response) => !!response.request().headers()['next-router-prefetch'] && new URL(response.url()).pathname === path, { timeout: 15_000 });
/**
 * A watch page is a page per watch, so the early ask a link makes on sight may hold only its loading frame, and is
 * often cut short when the card under it redraws. A pointer resting on the link asks for the whole page; this waits
 * until every ask for that page has ended and at least one arrived whole.
 */
async function holdPage(page: Page, link: Locator, path: string) {
  let asked = 0, ended = 0, whole = 0;
  const mine = (request: Request) => !!request.headers()['rsc'] && new URL(request.url()).pathname === path;
  const ask = (request: Request) => { if (mine(request)) asked += 1; };
  const arrive = (request: Request) => { if (mine(request)) { ended += 1; whole += 1; } };
  const fail = (request: Request) => { if (mine(request)) ended += 1; };
  page.on('request', ask); page.on('requestfinished', arrive); page.on('requestfailed', fail);
  try {
    await link.hover();
    for (let settled = 0; settled < 2; settled += 1) {
      await expect.poll(() => whole > 0 && ended === asked, { message: `${path} is held`, timeout: 15_000 }).toBe(true);
      await page.waitForTimeout(500);
    }
  } finally {
    page.off('request', ask); page.off('requestfinished', arrive); page.off('requestfailed', fail);
  }
}

for (const locale of ['en', 'ar'] as const) {
  for (const size of SIZES) {
    test(`held watch cards say their seller and auction wait for the connection (${locale} ${size.width})`, async ({ page, context, browserName }) => {
      test.skip(browserName !== 'chromium', 'the worker is driven through Chromium only');
      await page.setViewportSize(size);
      await serveCatalog(page, [listing(1), listing(2), listing(3, { sale_mode: 'auction', price: null, ends_at: '2026-12-20T18:00:00Z' })]);
      const listHeld = page.waitForEvent('requestfinished', { predicate: (request) => new URL(request.url()).pathname === catalog, timeout: 20_000 });
      const pageAhead = fetchedAhead(page, `/${locale}/watches`);
      await page.goto(`/${locale}/help`);
      await workerInCharge(page);
      await pageAhead;
      await page.waitForLoadState('networkidle');
      // A pointer resting on the link asks for the list ahead, so the list is held but no card has asked for its seller.
      const link = page.getByRole('link', { name: WORDS[locale].watches, exact: true }).filter({ visible: true }).first();
      await link.hover();
      await listHeld;

      await context.setOffline(true);
      await link.click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/watches$`));
      await expect(page.locator(cards), 'the held list is on screen').toHaveCount(3);
      await page.waitForTimeout(3000);
      await page.screenshot({ path: test.info().outputPath(`cards-offline-${locale}-${size.width}.png`) });
      await expect.soft(page.locator(`${cards} [aria-busy="true"]`), 'no card claims it is still checking while offline').toHaveCount(0);
      await expect.soft(page.locator(`${cards} .discovery-listing-seller`, { hasText: WORDS[locale].seller }), 'each card says its seller waits for the connection').toHaveCount(3);
      await expect.soft(page.locator(cards).getByText(WORDS[locale].auction, { exact: true }), 'the auction card says its auction waits for the connection').toHaveCount(1);

      await context.setOffline(false);
      await expect(page.locator(`${cards} .discovery-listing-seller`, { hasText: SELLER }), 'every seller arrives with no button pressed').toHaveCount(3, { timeout: 15_000 });
      await expect(page.locator(cards).getByText(WORDS[locale].notOpen, { exact: true }), 'the auction card shows its auction').toHaveCount(1, { timeout: 15_000 });
      await expect(page.locator(cards).getByText(WORDS[locale].auction, { exact: true })).toHaveCount(0);
      await expect(page.locator(`${cards} [aria-busy="true"]`)).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath(`cards-returned-${locale}-${size.width}.png`) });
    });

    test(`a watch page whose record is not held waits for the connection and opens by itself (${locale} ${size.width})`, async ({ page, context, browserName }) => {
      test.skip(browserName !== 'chromium', 'the worker is driven through Chromium only');
      await page.setViewportSize(size);
      await serveCatalog(page, [listing(1), listing(2), listing(3)]);
      // The page may ask ahead for a linked watch's record; refusing that early ask keeps the record from being held,
      // as for any watch page reached before its record was ever fetched.
      let ahead = true;
      await page.route((url) => url.pathname === `${catalog}/watch-2`, (route) => ahead
        ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', request_id: 'test' } }) })
        : route.fallback());
      await page.goto(`/${locale}/watches/watch-1`);
      await workerInCharge(page);
      const link = page.locator('#main-content').getByRole('link', { name: /Steel diver 2/ }).filter({ visible: true }).first();
      await holdPage(page, link, `/${locale}/watches/watch-2`);

      await context.setOffline(true);
      ahead = false;
      await link.click();
      await expect(page, 'the app opens the held page itself').toHaveURL(new RegExp(`/${locale}/watches/watch-2$`));
      await expect(page.locator('.bt-shell-connectivity'), 'the app says the connection is down').toBeVisible();
      await page.waitForTimeout(3000);
      await page.screenshot({ path: test.info().outputPath(`watch-offline-${locale}-${size.width}.png`) });
      await expect.soft(page.locator('#main-content .bt-skeleton, #main-content [aria-busy="true"]'), 'no loading frames while offline').toHaveCount(0);
      await expect.soft(page.getByRole('heading', { name: WORDS[locale].watch, exact: true }), 'the page says it waits for the connection').toBeVisible();

      await context.setOffline(false);
      await expect(page.getByRole('heading', { level: 1, name: 'Steel diver 2' }), 'the watch arrives with no button pressed').toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.bt-shell-connectivity')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: WORDS[locale].watch, exact: true })).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath(`watch-returned-${locale}-${size.width}.png`) });
    });

    test(`a held watch page says its similar watches wait for the connection (${locale} ${size.width})`, async ({ page, context, browserName }) => {
      test.skip(browserName !== 'chromium', 'the worker is driven through Chromium only');
      await page.setViewportSize(size);
      await serveCatalog(page, [listing(1), listing(2), listing(3)]);
      await page.goto(`/${locale}/watches`);
      await workerInCharge(page);
      // Each card asks for its own record, so the watch itself is held; its similar watches are a separate list.
      await expect(page.locator(`${cards} .discovery-listing-seller`, { hasText: SELLER })).toHaveCount(3, { timeout: 15_000 });
      await page.waitForLoadState('networkidle');
      const link = page.locator(cards).filter({ hasText: 'Steel diver 1' }).getByRole('link').first();
      await holdPage(page, link, `/${locale}/watches/watch-1`);

      await context.setOffline(true);
      await link.click();
      await expect(page, 'the app opens the held page itself').toHaveURL(new RegExp(`/${locale}/watches/watch-1$`));
      await expect(page.getByRole('heading', { level: 1, name: 'Steel diver 1' }), 'the held watch shows').toBeVisible();
      await page.waitForTimeout(3000);
      const similar = page.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: locale === 'ar' ? 'ساعات مشابهة' : 'Similar watches', exact: true }) });
      await similar.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath(`similar-offline-${locale}-${size.width}.png`) });
      await expect.soft(similar.locator('[role="status"], [aria-busy="true"]'), 'similar watches do not claim to be on their way while offline').toHaveCount(0);
      await expect.soft(similar.getByRole('heading', { name: WORDS[locale].similar, exact: true }), 'similar watches say they wait for the connection').toBeVisible();

      await context.setOffline(false);
      await expect(similar.getByRole('link', { name: /Steel diver 2/ }), 'similar watches arrive with no button pressed').toBeVisible({ timeout: 15_000 });
      await expect(similar.getByRole('heading', { name: WORDS[locale].similar, exact: true })).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath(`similar-returned-${locale}-${size.width}.png`) });
    });
  }
}
