import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';

/*
 * A watch page shows its photos, disclosures, seller facts, sale state and what was checked.
 * A private seller's watch names the independent inspection result when one is recorded, and
 * says plainly that none is recorded yet otherwise; a business's watch names its onboarding.
 * Each case is pictured at 1440 and 390 wide, at the top and at the checked line.
 */

const API = '/api/web/v1';
const WATCHES = `${API}/catalog/v1/discovery/watches`;
const AUCTIONS = `${API}/auction/v2/auctions`;
const SELLER = '5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e';
const CREDIT = 'Joe Haupt · https://www.flickr.com/photos/51764518@N02/ · CC BY-SA 2.0 · https://creativecommons.org/licenses/by-sa/2.0/ · Cropped and resized';
const SIZES = [
  { name: '1440', options: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  { name: '390', options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
] as const;

type Case = { name: string; id: string; title?: string; others?: string[]; seller: Record<string, unknown>; assurance: { kind: string; status: string }; line: { en: string; ar: string } };
const CASES: Case[] = [
  {
    name: 'private-no-result', id: '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e41',
    seller: { id: SELLER, city: null, display_name: 'Private seller', kind: 'private', completed_sales: null, joined_at: null, review_distribution: null },
    assurance: { kind: 'private_inspection', status: 'unavailable' }, line: { en: en.inspectionNone, ar: ar.inspectionNone },
  },
  {
    name: 'private-passed', id: '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e42',
    seller: { id: SELLER, city: 'Beirut', display_name: 'Private seller', kind: 'private', completed_sales: 3, joined_at: '2025-03-01T00:00:00Z', review_distribution: [0, 0, 0, 1, 2] },
    assurance: { kind: 'private_inspection', status: 'passed' }, line: { en: en.passed, ar: ar.passed },
  },
  {
    name: 'business-onboarded', id: '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e43',
    seller: { id: SELLER, city: 'Beirut', display_name: 'Hamra Watch House', kind: 'dealer', completed_sales: 12, joined_at: '2025-01-01T00:00:00Z', review_distribution: [0, 0, 1, 2, 9] },
    assurance: { kind: 'official_business', status: 'onboarded' }, line: { en: en.official, ar: ar.official },
  },
  {
    name: 'long-names', id: '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e44', title: 'Citizen Promaster Eco-Drive Diver AP0440',
    others: ['Citizen Eco-Drive Radio Controlled', 'Casio G-Shock Frogman GWF-1000', 'Seiko 5 Sports SNZH53'],
    seller: { id: SELLER, city: 'Hamra, Beirut', display_name: 'Hamra Watch House', kind: 'dealer', completed_sales: 12, joined_at: '2025-01-01T00:00:00Z', review_distribution: [0, 0, 1, 2, 9] },
    assurance: { kind: 'official_business', status: 'onboarded' }, line: { en: en.official, ar: ar.official },
  },
];

const summary = (id: string, title: string) => ({
  id, revision: 1, title, brand: title.split(' ')[0], model: title.split(' ').slice(1).join(' '), location: 'Hamra, Beirut',
  price: { amount: '180.00', currency: 'USD' }, sale_mode: 'fixed', sale_state: 'available', thumbnail: null, published_at: '2026-11-01T00:00:00Z', ends_at: null, demo: false,
});

const detail = (item: Case) => ({
  id: item.id, revision: 3, title: item.title ?? 'Omega Speedmaster Professional', brand: 'Omega', model: 'Speedmaster Professional', location: 'Beirut',
  price: { amount: '4250.00', currency: 'USD' }, sale_mode: 'fixed', sale_state: 'available', thumbnail: null, published_at: '2026-11-01T00:00:00Z', ends_at: null, demo: false,
  history_next_cursor: null, history_revision: 1, history: [], no_documents: true, reference: '311.30.42.30.01.005', year: 2021, component_wear: {},
  description: 'Worn twice and kept in its box.', condition: 'Excellent', included_items: ['box'], modified: false, modified_parts: [],
  photos: [{ id: 'photo-1', url: '/demo/watches/omega-x33-mars.jpg', alt: 'Omega watch on a desk', alt_ar: 'ساعة أوميغا على مكتب', credit: CREDIT }],
  media_state: 'available', seller: item.seller, assurance: item.assurance,
});

/** Answers the watch, the seller's other listings (none unless the case names some), an empty similar list, no auction for a fixed-price sale and a signed-out session; anything else is missing. */
async function serve(page: Page, item: Case) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === WATCHES && url.searchParams.has('seller_id')) {
      const items = (item.others ?? []).map((title, n) => summary(`7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3f${String(n).padStart(2, '0')}`, title));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items, next_cursor: null, server_time: '2026-11-29T10:00:00Z' }) });
    }
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === `${WATCHES}/${item.id}`) return reply(detail(item));
    if (path === WATCHES) return reply({ items: [], next_cursor: null, server_time: '2026-11-29T10:00:00Z' });
    if (path === AUCTIONS) return reply({ items: [] });
    return reply({ error: { code: 'unavailable', request_id: 'watch-detail' } }, path.endsWith('/accounts/refresh') ? 401 : 404);
  });
}

async function picture(browser: Browser, baseURL: string, info: TestInfo, item: Case, locale: 'en' | 'ar', size: (typeof SIZES)[number]) {
  const context = await browser.newContext({ ...size.options, baseURL, colorScheme: 'light', locale: locale === 'ar' ? 'ar-LB' : 'en-US' });
  await context.addCookies([
    { name: 'bt-theme', value: 'light', url: baseURL, sameSite: 'Lax' },
    { name: 'bt-locale', value: locale, url: baseURL, sameSite: 'Lax' },
  ]);
  const page = await context.newPage();
  try {
    await serve(page, item);
    await page.goto(`/${locale}/watches/${item.id}`);
    await expect(page.locator('main').first()).toBeVisible();
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    await page.evaluate(() => document.fonts.ready);
    const line = page.getByText(item.line[locale], { exact: true }).first();
    await expect(line).toBeVisible();
    // The photo holds its own room: a collapsed frame would hide the watch.
    const photo = page.locator('.discovery-hero-frame [data-image-state]');
    await expect(photo).toHaveAttribute('data-image-state', 'ready');
    const frame = (await photo.boundingBox())!;
    expect(frame.width).toBeGreaterThan(250);
    expect(frame.height).toBeGreaterThan(frame.width * 0.7);
    await expect(page.getByText(locale === 'ar' ? ar.assuranceUnavailable : en.assuranceUnavailable, { exact: true })).toHaveCount(0);
    await page.waitForTimeout(1_000);
    // No name loses its end: the page title and every other-listing name show whole.
    if (item.others) await expect(page.locator('.discovery-similar-link')).toHaveCount(item.others.length);
    const cut = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('h1, .discovery-similar-link')]
      .filter((el) => {
        const box = el.getBoundingClientRect();
        const frame = (el.closest('.bt-card, .hx-head') ?? document.documentElement).getBoundingClientRect();
        return el.scrollWidth > el.clientWidth + 1 || box.right > frame.right + 1 || box.left < frame.left - 1;
      })
      .map((el) => el.textContent));
    expect(cut).toEqual([]);
    const top = info.outputPath(`watch-${item.name}-${locale}-${size.name}.png`);
    await page.screenshot({ path: top, animations: 'disabled' });
    await info.attach(`watch-${item.name}-${locale}-${size.name}`, { path: top, contentType: 'image/png' });
    await line.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    const checked = info.outputPath(`watch-${item.name}-${locale}-${size.name}-checked.png`);
    await page.screenshot({ path: checked, animations: 'disabled' });
    await info.attach(`watch-${item.name}-${locale}-${size.name}-checked`, { path: checked, contentType: 'image/png' });
  } finally {
    await context.close();
  }
}

for (const item of CASES) {
  test(`watch page says what was checked: ${item.name}`, async ({ browser, baseURL }, info) => {
    for (const size of SIZES) for (const locale of ['en', 'ar'] as const) await picture(browser, baseURL!, info, item, locale, size);
  });
}
