import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { catalog, listing, serveCatalog } from '../fixtures/catalog';

/**
 * The second half of the fetched-ahead list check: what is already held on screen after the connection drops.
 * A card the list holds, the single watch page, its similar watches and its own blocks (the auction, the private
 * maximum, Buy Now and the seller's other listings) each say they wait for the connection, instead of a busy line or
 * loading frames that never resolve, and each fills by itself when the connection returns; so does the watch's photo.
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
    busy: ['Loading the auction…', 'Loading your activity…', 'Checking current state…', 'Finding available watches…'],
    auctionWaits: 'The auction will show when the connection returns.',
    activityWaits: 'Your activity will show when the connection returns.',
    stateWaits: 'The current state will show when the connection returns.',
    listingsWaits: "This seller's other listings will show when the connection returns.",
    sellerListings: 'Available listings from this seller',
    buyNow: 'Buy now',
  },
  ar: {
    watches: 'الساعات',
    seller: 'سيظهر البائع عند عودة الاتصال.',
    auction: 'سيظهر المزاد عند عودة الاتصال.',
    watch: 'ستظهر هذه الساعة هنا عند عودة الاتصال.',
    similar: 'ستظهر الساعات المشابهة هنا عند عودة الاتصال.',
    notOpen: 'لم يُفتح المزاد بعد',
    busy: ['جارٍ تحميل المزاد…', 'جارٍ تحميل نشاطك…', 'جارٍ التحقق من الحالة الحالية…', 'جارٍ البحث عن الساعات المتاحة…'],
    auctionWaits: 'سيظهر المزاد عند عودة الاتصال.',
    activityWaits: 'سيظهر نشاطك عند عودة الاتصال.',
    stateWaits: 'ستظهر الحالة الحالية عند عودة الاتصال.',
    listingsWaits: 'ستظهر إعلانات هذا البائع الأخرى عند عودة الاتصال.',
    sellerListings: 'الإعلانات المتاحة لهذا البائع',
    buyNow: 'اشترِ الآن',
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
/**
 * Waits until the worker holds every piece of the site's own code the page asked it for. The worker keeps that code as
 * it passes through, a moment after handing it over. A wait for a quiet network is no stand-in: a request the page
 * before started as it was left can stay open forever, so the network never reads as quiet.
 */
async function codeHeld(page: Page) {
  await expect.poll(() => page.evaluate(async () => {
    const asked = performance.getEntriesByType('resource')
      .filter((entry) => (entry as PerformanceResourceTiming).workerStart > 0 && new URL(entry.name).pathname.startsWith('/_next/static/'))
      .map((entry) => entry.name);
    const held = await Promise.all(asked.map((url) => caches.match(url)));
    return held.filter((response) => !response).length;
  }), { message: 'the worker holds the code the page asked it for' }).toBe(0);
}
const fetchedAhead = (page: Page, path: string) => page.waitForResponse((response) => !!response.request().headers()['next-router-prefetch'] && new URL(response.url()).pathname === path, { timeout: 15_000 });
/**
 * Opens a page and holds one watch page linked from it. A watch page is a page per watch: the app may ask for it as
 * soon as its link is on screen, or when a pointer rests on the link, and an ask still streaming when the connection
 * drops holds nothing. Next stops reading an ask itself once it has the part of the page it keeps, which the browser
 * reports as aborted, so an ask counts as ended whether it arrived whole or Next cut it. Resolves with the link once
 * the page was asked for and every ask has ended; if it was never asked for, the page is opened afresh, up to three
 * times. A failure names each ask's end.
 */
async function holdWatchPage(page: Page, path: string, open: () => Promise<Locator>) {
  const mine = (request: Request) => !!request.headers()['rsc'] && new URL(request.url()).pathname === path;
  const kind = (request: Request) => Object.keys(request.headers()).filter((name) => name.startsWith('next-router')).join('+') || 'page';
  const tries: string[] = [];
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const asks = new Map<Request, string>();
    const started = Date.now();
    const asked = (request: Request) => { if (mine(request)) asks.set(request, `${Date.now() - started}ms ${kind(request)}: asked`); };
    const whole = (request: Request) => { if (asks.has(request)) asks.set(request, asks.get(request)!.replace(/asked$/, 'whole')); };
    const cut = (request: Request) => { if (asks.has(request)) asks.set(request, asks.get(request)!.replace(/asked$/, request.failure()?.errorText ?? 'failed')); };
    page.on('request', asked); page.on('requestfinished', whole); page.on('requestfailed', cut);
    const held = () => {
      const ends = [...asks.values()];
      return ends.length > 0 && !ends.some((end) => end.endsWith('asked'));
    };
    const settled = async (until: number) => {
      while (Date.now() < until) { if (held()) return true; await page.waitForTimeout(100); }
      return held();
    };
    try {
      const link = await open();
      await link.hover();
      if (await settled(Date.now() + 10_000)) {
        // Still held half a second later: no new ask started in between, or the one that did has ended.
        await page.waitForTimeout(500);
        if (await settled(Date.now() + 10_000)) return link;
      }
    } finally {
      page.off('request', asked); page.off('requestfinished', whole); page.off('requestfailed', cut);
    }
    tries.push(`try ${attempt}: ${[...asks.values()].join(', ') || 'never asked'}`);
  }
  throw new Error(`${path} was never held: ${tries.join('; ')}`);
}

// The watch page's own blocks (Buy Now, the auction, the private maximum) take their listing's id, which is a uuid.
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const PHOTOS = '/demo/watches/offline-test/';
// A one-pixel PNG, enough for the photo to decode.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const BUSY = '#main-content [aria-busy="true"], #main-content .bt-placeholder, #main-content .bt-skeleton, #main-content .pg-skeleton';

/**
 * Serves three fixed-price watches with a photo and a seller who has other listings, the reads of the watch page's own
 * blocks (no auction, Buy Now available), and the photos, which fail while `net.down` is set: a photo the page asks
 * for while the connection is down never arrives.
 */
async function serveWatchPages(page: Page) {
  const net = { down: false };
  const items = [1, 2, 3].map((n) => listing(n, { id: uuid(n) }));
  await serveCatalog(page, items, { detail: (item) => ({
    seller: { id: 'seller-1', display_name: SELLER, kind: 'dealer', completed_sales: 4, joined_at: null },
    photos: [{ id: `photo-${item.id}`, url: `${PHOTOS}${item.id}.png`, alt: String(item.title), alt_ar: null, credit: null }],
  }) });
  await page.route((url) => url.pathname.startsWith(PHOTOS), (route) => net.down
    ? route.abort('internetdisconnected')
    : route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }));
  await page.route((url) => url.pathname === '/api/web/v1/auction/v2/auctions', (route) => route.fulfill({ json: { items: [] } }));
  await page.route((url) => /^\/api\/web\/v1\/orders\/v1\/listings\/[^/]+\/availability$/.test(url.pathname), (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').slice(-2)[0]);
    return route.fulfill({ json: { watch_id: id, listing_id: id, sale_mode: 'fixed', status: 'available', revision: 1 } });
  });
  return net;
}

/**
 * Opens one watch page first, so the code of its own blocks is held by the worker, then holds the first watch's page
 * from the Watches list, where each card has asked for its watch's record but nothing has asked for its blocks' reads.
 */
async function holdWatchFromList(page: Page, locale: 'en' | 'ar') {
  await page.goto(`/${locale}/help`);
  await workerInCharge(page);
  await page.goto(`/${locale}/watches/${uuid(2)}`);
  await expect(page.locator('.checkout-slot').getByRole('link', { name: WORDS[locale].buyNow }), 'a watch page with its own blocks opened first').toBeVisible({ timeout: 15_000 });
  await codeHeld(page);
  return holdWatchPage(page, `/${locale}/watches/${uuid(1)}`, async () => {
    await page.goto(`/${locale}/watches`);
    await workerInCharge(page);
    await expect(page.locator(`${cards} .discovery-listing-seller`, { hasText: SELLER })).toHaveCount(3, { timeout: 15_000 });
    await codeHeld(page);
    return page.locator(cards).filter({ hasText: 'Steel diver 1' }).getByRole('link').first();
  });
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
      await codeHeld(page);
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
      // Holding the watch page may take up to three fresh loads.
      test.setTimeout(120_000);
      await serveCatalog(page, [listing(1), listing(2), listing(3)]);
      // The page may ask ahead for a linked watch's record; refusing that early ask keeps the record from being held,
      // as for any watch page reached before its record was ever fetched.
      let ahead = true;
      await page.route((url) => url.pathname === `${catalog}/watch-2`, (route) => ahead
        ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', request_id: 'test' } }) })
        : route.fallback());
      const link = await holdWatchPage(page, `/${locale}/watches/watch-2`, async () => {
        await page.goto(`/${locale}/watches/watch-1`);
        await workerInCharge(page);
        return page.locator('#main-content').getByRole('link', { name: /Steel diver 2/ }).filter({ visible: true }).first();
      });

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
      // Holding the watch page may take up to three fresh loads.
      test.setTimeout(120_000);
      await serveCatalog(page, [listing(1), listing(2), listing(3)]);
      const link = await holdWatchPage(page, `/${locale}/watches/watch-1`, async () => {
        await page.goto(`/${locale}/watches`);
        await workerInCharge(page);
        // Each card asks for its own record, so the watch itself is held; its similar watches are a separate list.
        await expect(page.locator(`${cards} .discovery-listing-seller`, { hasText: SELLER })).toHaveCount(3, { timeout: 15_000 });
        await codeHeld(page);
        return page.locator(cards).filter({ hasText: 'Steel diver 1' }).getByRole('link').first();
      });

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

    test(`a held watch page's own blocks wait for the connection and fill by themselves (${locale} ${size.width})`, async ({ page, context, browserName }) => {
      test.skip(browserName !== 'chromium', 'the worker is driven through Chromium only');
      await page.setViewportSize(size);
      // Holding the watch page may take up to three fresh loads.
      test.setTimeout(120_000);
      const net = await serveWatchPages(page);
      const link = await holdWatchFromList(page, locale);

      net.down = true;
      await context.setOffline(true);
      await link.click();
      await expect(page, 'the app opens the held page itself').toHaveURL(new RegExp(`/${locale}/watches/${uuid(1)}$`));
      await expect(page.getByRole('heading', { level: 1, name: 'Steel diver 1' }), 'the held watch shows').toBeVisible();
      await page.waitForTimeout(3000);
      await page.screenshot({ path: test.info().outputPath(`blocks-offline-${locale}-${size.width}.png`), fullPage: true });
      const words = WORDS[locale];
      const listings = page.getByRole('heading', { level: 2, name: words.sellerListings, exact: true }).locator('xpath=..');
      await expect.soft(page.locator(BUSY), 'nothing on the watch page claims to be on its way while offline').toHaveCount(0);
      for (const busy of words.busy) await expect.soft(page.getByText(busy, { exact: true }), `no "${busy}" while offline`).toHaveCount(0);
      await expect.soft(page.locator('.auction-feature').getByText(words.auctionWaits, { exact: true }), 'the auction block says it waits for the connection').toBeVisible();
      await expect.soft(page.locator('.proxy-panel').getByText(words.activityWaits, { exact: true }), 'the private maximum block says it waits for the connection').toBeVisible();
      await expect.soft(page.locator('.checkout-slot').getByText(words.stateWaits, { exact: true }), 'the Buy Now block says it waits for the connection').toBeVisible();
      await expect.soft(listings.getByText(words.listingsWaits, { exact: true }), "the seller's other listings say they wait for the connection").toBeVisible();

      net.down = false;
      await context.setOffline(false);
      await expect(page.locator('.checkout-slot').getByRole('link', { name: words.buyNow }), 'Buy Now arrives with no button pressed').toBeVisible({ timeout: 15_000 });
      await expect(listings.getByRole('link', { name: 'Steel diver 2' }), "the seller's other listings arrive with no button pressed").toBeVisible({ timeout: 15_000 });
      // This watch has no auction, so once the auction is read its two blocks have nothing to show.
      await expect(page.locator('.auction-feature, .proxy-panel'), 'the auction blocks are read with no button pressed').toHaveCount(0, { timeout: 15_000 });
      for (const wait of [words.auctionWaits, words.activityWaits, words.stateWaits, words.listingsWaits]) await expect(page.getByText(wait, { exact: true })).toHaveCount(0);
      await expect(page.locator(BUSY)).toHaveCount(0, { timeout: 15_000 });
      await page.screenshot({ path: test.info().outputPath(`blocks-returned-${locale}-${size.width}.png`), fullPage: true });
    });

    test(`a held watch page shows its photo when the connection returns (${locale} ${size.width})`, async ({ page, context, browserName }) => {
      test.skip(browserName !== 'chromium', 'the worker is driven through Chromium only');
      await page.setViewportSize(size);
      // Holding the watch page may take up to three fresh loads.
      test.setTimeout(120_000);
      const net = await serveWatchPages(page);
      const link = await holdWatchFromList(page, locale);

      net.down = true;
      await context.setOffline(true);
      await link.click();
      await expect(page, 'the app opens the held page itself').toHaveURL(new RegExp(`/${locale}/watches/${uuid(1)}$`));
      const photo = page.locator('.discovery-hero-photo .discovery-photo');
      await expect(photo, 'the photo cannot arrive while offline').toHaveAttribute('data-photo-state', 'unavailable', { timeout: 15_000 });
      // Long enough for any quick retries to be spent while the connection is still down.
      await page.waitForTimeout(3000);
      await page.screenshot({ path: test.info().outputPath(`photo-offline-${locale}-${size.width}.png`) });

      net.down = false;
      await context.setOffline(false);
      await expect(photo, 'the photo arrives with no button pressed').toHaveAttribute('data-photo-state', 'ready', { timeout: 15_000 });
      await expect(photo.locator('img')).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`photo-returned-${locale}-${size.width}.png`) });
    });
  }
}
