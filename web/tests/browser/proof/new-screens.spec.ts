import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import listings from '../../../../demo/listings.json';
import manifest from '../../../../demo/images-manifest.json';

/**
 * Pictures of the new Watches page, one watch's page and the header logo options, with the demo
 * watches in place. The check stack holds no published watch, so the browser answers the watch
 * reads from the demo data file, shaped the way the catalog answers them; the pages, components
 * and photos are the real ones. Sizes match the live pictures: desktop 1440x900, and phone
 * 390x844 at pixel ratio 3, English, light theme, as a guest.
 */
const API = '/api/web/v1';
const WATCHES = `${API}/catalog/v1/discovery/watches`;
const NOW = new Date();
const SIZES = [
  { name: '1440', options: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  { name: '390', options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
] as const;
const LOGOS = ['current', 'wordmark', 'emblem', 'flat'] as const;

type Item = (typeof listings.listings)[number];
const assets = new Map(manifest.assets.map((asset) => [asset.id, asset as typeof asset & { credit?: string; changes?: string }]));
const id = (index: number) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000).toISOString();

function photo(item: Item, asset: string) {
  const found = assets.get(asset)!;
  const credit = [found.credit, found.source_url, found.license, found.license_url, found.changes].filter(Boolean).join(' · ');
  return { id: asset, url: `/demo/watches/${found.file}`, alt: found.alt_en || `${item.brand} ${item.model}`, alt_ar: found.alt_ar || null, credit };
}

function summary(item: Item, index: number) {
  return {
    id: id(index), revision: 1, title: `${item.brand} ${item.model}`.trim(), brand: item.brand, model: item.model,
    location: item.location, price: { amount: (item.price_minor / 100).toFixed(2), currency: 'USD' as const },
    sale_mode: (item.sale_mode === 'auction' ? 'auction' : item.sale_mode === 'offer' ? 'offer' : 'fixed') as 'fixed' | 'auction' | 'offer',
    sale_state: 'available' as const, thumbnail: photo(item, item.image_ids[0]),
    published_at: minutes(-30 - index * 45), ends_at: item.sale_mode === 'auction' ? minutes(50) : null, demo: true,
  };
}

function detail(item: Item, index: number) {
  return {
    ...summary(item, index), history_next_cursor: null, history_revision: null, no_documents: true, history: null,
    reference: null, year: item.year ?? null, component_wear: { case: item.case_wear }, description: '',
    condition: item.condition, included_items: [], modified: false, modified_parts: [],
    photos: item.image_ids.map((asset) => photo(item, asset)), media_state: 'available' as const,
    seller: { id: null, city: null, display_name: item.seller_type === 'dealer' ? 'Watch dealer' : 'Private seller',
      kind: item.seller_type === 'dealer' ? 'dealer' as const : 'private' as const, completed_sales: null, joined_at: null, review_distribution: null },
    assurance: item.seller_type === 'dealer' ? { kind: 'official_business' as const, status: 'onboarded' as const } : { kind: 'private_inspection' as const, status: 'pending' as const },
  };
}

const items = listings.listings.map(summary);

/** Answers the catalog's watch reads from the demo data; every other read answers as it does for a guest with nothing to show. */
async function serve(page: Page) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === WATCHES) {
      const query = url.searchParams;
      const words = (query.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const amount = (item: (typeof items)[number]) => Number(item.price.amount);
      let list = query.has('seller_id') ? [] : items.filter((item) =>
        (!query.get('sale_mode') || item.sale_mode === query.get('sale_mode'))
        && (!query.get('brand') || item.brand.toLowerCase() === query.get('brand')!.toLowerCase())
        && words.every((word) => `${item.title} ${item.location}`.toLowerCase().includes(word))
        && (!query.get('min_price') || amount(item) >= Number(query.get('min_price')))
        && (!query.get('max_price') || amount(item) <= Number(query.get('max_price'))));
      const sort = query.get('sort') ?? 'newest';
      list = [...list].sort((a, b) => sort === 'price_desc' ? amount(b) - amount(a) : sort === 'price_asc' ? amount(a) - amount(b)
        : sort === 'ending_soon' ? (a.ends_at ?? '9').localeCompare(b.ends_at ?? '9') : b.published_at.localeCompare(a.published_at));
      const total = list.length;
      if (query.get('limit')) list = list.slice(0, Number(query.get('limit')));
      return reply({ total, items: list, next_cursor: null, server_time: NOW.toISOString() });
    }
    const one = path.match(new RegExp(`^${WATCHES}/([^/]+)(/auction)?$`));
    const index = one ? items.findIndex((item) => item.id === decodeURIComponent(one[1])) : -1;
    if (one && index >= 0) {
      const item = listings.listings[index];
      if (!one[2]) return reply(detail(item, index));
      if (item.sale_mode !== 'auction') return reply({ state: 'unavailable', snapshot: null });
      const price = items[index].price;
      return reply({ state: 'available', snapshot: { auction_id: id(100 + index), listing_id: items[index].id, revision: 1, last_sequence: 0,
        current_price: price, opening_price: price, server_time: NOW.toISOString(), starts_at: minutes(-10), ends_at: minutes(50), end_version: 1,
        status: 'open', bids: [], history_truncated: false } });
    }
    // Buy Now asks the orders side whether the watch can be bought; it answers for the demo watches the same way.
    const stock = path.match(new RegExp(`^${API}/orders/v1/listings/([^/]+)/availability$`));
    const held = stock ? items.findIndex((item) => item.id === decodeURIComponent(stock[1])) : -1;
    if (stock && held >= 0) return reply({ watch_id: items[held].id, listing_id: items[held].id, sale_mode: items[held].sale_mode, status: 'available', revision: 1, is_demo: true });
    return route.continue();
  });
}

async function picture(browser: Browser, baseURL: string, info: TestInfo, name: string, size: (typeof SIZES)[number], address: (page: Page) => Promise<string>) {
  const context = await browser.newContext({ ...size.options, baseURL, colorScheme: 'light', locale: 'en-US' });
  await context.addCookies([
    { name: 'bt-theme', value: 'light', url: baseURL, sameSite: 'Lax' },
    { name: 'bt-locale', value: 'en', url: baseURL, sameSite: 'Lax' },
  ]);
  const page = await context.newPage();
  try {
    await serve(page);
    await page.goto(await address(page));
    await expect(page.locator('main').first()).toBeVisible();
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    await page.evaluate(() => document.fonts.ready);
    // Photos further down load lazily and may never start, so only the ones on screen are awaited, for a bounded time.
    await page.evaluate(() => Promise.race([
      Promise.all([...document.images].filter((image) => {
        const box = image.getBoundingClientRect();
        return !image.complete && box.bottom > 0 && box.top < window.innerHeight && box.width > 0;
      }).map((image) => new Promise((done) => { image.addEventListener('load', done, { once: true }); image.addEventListener('error', done, { once: true }); }))),
      new Promise((done) => setTimeout(done, 10_000)),
    ]));
    await page.waitForTimeout(1_500);
    const file = info.outputPath(`new-${name}-${size.name}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    await info.attach(`new-${name}-${size.name}`, { path: file, contentType: 'image/png' });
    return page;
  } finally {
    if (!name.startsWith('logo-')) await context.close();
  }
}

/** The first watch on the new Watches page, opened the way a guest opens it. */
async function firstWatch(page: Page) {
  await page.goto('/en/watches');
  const card = page.locator('main a[href^="/en/watches/"]').first();
  await expect(card).toBeAttached({ timeout: 30_000 });
  return new URL((await card.getAttribute('href'))!, 'http://stack').pathname;
}

test.describe('the new screens, with the demo watches', () => {
  test.beforeEach(({ browserName }, info) => {
    test.skip(browserName !== 'chromium' || info.project.name !== 'desktop-chromium', 'pictured once, at both sizes, from the desktop run');
  });
  test.setTimeout(180_000);

  for (const size of SIZES) {
    test(`Watches at ${size.name}`, async ({ browser, baseURL }, info) => {
      await picture(browser, baseURL!, info, 'watches', size, async () => '/en/watches');
    });
    test(`one watch at ${size.name}`, async ({ browser, baseURL }, info) => {
      await picture(browser, baseURL!, info, 'watch', size, firstWatch);
    });
    for (const logo of LOGOS) {
      test(`header with the ${logo} logo at ${size.name}`, async ({ browser, baseURL }, info) => {
        const page = await picture(browser, baseURL!, info, `logo-${logo}`, size, async () => `/en/watches?logo=${logo}`);
        try {
          const brand = page.locator('.bt-shell-brand').filter({ visible: true }).first();
          await expect(brand).toHaveAttribute('data-logo', logo);
          const box = await brand.boundingBox();
          await writeFile(info.outputPath(`new-logo-${logo}-${size.name}.json`), JSON.stringify(box));
          await info.attach(`new-logo-${logo}-${size.name}-box`, { path: info.outputPath(`new-logo-${logo}-${size.name}.json`), contentType: 'application/json' });
        } finally {
          await page.context().close();
        }
      });
    }
  }
});
