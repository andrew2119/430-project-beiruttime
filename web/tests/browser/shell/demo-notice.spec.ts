import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * The site shows businesses it has no tie to. Every page ends with the site note,
 * and each real business the demo records present carries its own short note wherever
 * its name is printed. Any other business, and a private seller, carries none.
 */

const COPY = {
  en: { site: 'Student course project demo. Not affiliated with any business shown.', business: 'Demo profile, not affiliated', seller: 'The independent seller' },
  ar: { site: 'عرض تجريبي لمشروع طلابي ضمن مقرر دراسي. لا صلة له بأي نشاط تجاري معروض.', business: 'ملف تجريبي، بلا ارتباط رسمي', seller: 'البائع المستقل' },
} as const;
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;

// All of it on screen, less the fraction of a pixel lost where a box edge lands between pixels:
// a page whose height ends on a fraction cannot scroll that last fraction into view.
// The allowance is one pixel of the box's height, so a fixed ratio does not shrink it on a short box.
const wholeOnScreen = async (box: Locator) => {
  const height = (await box.boundingBox())?.height ?? 0;
  await expect(box).toBeInViewport({ ratio: height > 1 ? 1 - 1 / height : 1 });
};

const api = '/api/web/v1';
const DEALER = '8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b';
const PRESENTED = 'Boutique961';
const UNLISTED = 'Sample Dealer';

type Answers = Record<string, ((url: URL) => unknown) | undefined>;
type Seller = 'dealer' | 'private';

const directory = (name: string): Answers => ({
  [`${api}/identity/v2/businesses`]: () => ({
    items: [{ id: DEALER, public_name: name, kind: 'dealer', capabilities: ['sales', 'servicing'], state: 'active', revision: 2, sample: true, platform_onboarded: true, authenticated_business: true, independent_watch_authentication_required: false }],
    page: 1, page_size: 25, total: 1,
  }),
});

const services = (name: string): Answers => {
  const listed = { organization_id: DEALER, revision: 1, display_name: name, kind: 'dealer', sample: true, capabilities: ['servicing'], contact: '+961 1 000 000', visit_en: 'By appointment', visit_ar: 'بموعد مسبق', scope_en: 'Watch servicing', scope_ar: 'صيانة الساعات' };
  return {
    [`${api}/service-operations/v1/directory/businesses`]: () => ({ items: [listed], total: 1, next_after: null }),
    [`${api}/service-operations/v1/directory/businesses/${DEALER}`]: () => listed,
  };
};

const brands: Answers = {
  [`${api}/catalog/v1/brand-options/brands`]: () => ({
    items: [['Chronaq', DEALER], ['Sample Brand', '3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a']].map(([name, id]) => ({ organization_id: id, name: { en: name, ar: name }, kind: 'brand', status: 'onboarded', offerings: ['customization'], sample: true })),
    next_after: null,
  }),
};

const profile = (kind: Seller, name: string): Answers => ({
  [`${api}/identity/v1/public-profiles/${DEALER}`]: url => ({
    schema_version: 'public-profile.v1', subject_id: DEALER, operation_id: url.searchParams.get('operation_id'), revision: 1, state: 'ready',
    identity: { name, city: 'Beirut', kind, member_since: '2026-01-01T00:00:00Z', verification: kind === 'private' ? 'private_seller_approved' : 'dealer_business_verified', logo: null, banner: null },
    sales: { state: 'ready', released_count: 0 },
    reviews: { state: 'ready', distribution: [0, 0, 0, 0, 0] },
    listings: { state: 'ready', page: 1, page_size: 20, total: 0, items: [] },
  }),
});

const watch = (kind: Seller, name: string): Answers => ({
  [`${api}/catalog/v1/discovery/watches/watch`]: () => ({
    id: 'watch', revision: 3, title: 'Sample watch', brand: 'Sample', model: 'Model', location: 'Beirut', sale_mode: 'fixed', sale_state: 'available',
    price: { amount: '5000.00', currency: 'USD' }, thumbnail: null, published_at: '2026-01-01T00:00:00Z', ends_at: null, demo: false, description: '',
    condition: 'Declared', included_items: [], modified: false, modified_parts: [], photos: [],
    seller: { id: DEALER, display_name: name, kind, city: 'Beirut', completed_sales: 0, joined_at: null },
    assurance: { kind: 'private_inspection', status: 'unavailable' }, history: [], history_revision: 1, history_next_cursor: null,
  }),
  [`${api}/catalog/v1/discovery/watches`]: () => ({ items: [], next_cursor: null, server_time: '2026-01-01T00:00:00Z' }),
});

/** A guest: only the listed reads answer; the session refresh is refused and anything else is an outage. */
async function serve(page: Page, answers: Answers) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const answer = answers[url.pathname];
    const status = answer ? 200 : url.pathname === `${api}/identity/v1/accounts/refresh` ? 401 : 503;
    const body = answer ? answer(url) : { error: { code: status === 401 ? 'unauthorized' : 'unavailable', request_id: 'demo-notice' } };
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

// Each spot is the business name followed by its note.
const PLACES = [
  { name: 'official-businesses', path: '/business', answers: directory(PRESENTED), spots: ['.business-card h2 + small'] },
  { name: 'official-care', path: `/services?business=${DEALER}`, answers: services(PRESENTED), spots: ['.directory-business h2 + small', '.directory-detail h2 + small'] },
  { name: 'seller-profile', path: `/sellers/${DEALER}`, answers: profile('dealer', PRESENTED), spots: ['main h2.bt-heading + small'] },
  { name: 'watch-seller', path: '/watches/watch', answers: watch('dealer', PRESENTED), spots: ['.discovery-detail-copy section h3 + small'] },
  // The name a listing stores, which the page prints when the business record cannot be read.
  { name: 'watch-seller-stored-name', path: '/watches/watch', answers: watch('dealer', `Demonstration ${PRESENTED}`), spots: ['.discovery-detail-copy section h3 + small'] },
] as const;

for (const locale of ['en', 'ar'] as const) {
  const t = COPY[locale];
  for (const [size, viewport] of Object.entries(SIZES)) {
    for (const place of PLACES) {
      test(`${place.name} says the business is not affiliated, in ${locale} on a ${size}`, async ({ page }, testInfo) => {
        await page.setViewportSize(viewport);
        await serve(page, place.answers);
        await page.goto(`/${locale}${place.path}`);
        for (const spot of place.spots) {
          const note = page.locator(spot);
          await expect(note).toHaveText(t.business);
          await note.scrollIntoViewIfNeeded();
          await wholeOnScreen(note);
        }
        await expect(page.locator('main').getByText(t.business, { exact: true })).toHaveCount(place.spots.length);
        // The note says it, so the general sample line is not repeated beside it.
        await expect(page.locator('.directory-demo')).toHaveCount(0);
        const shot = (name: string) => page.screenshot({ path: `test-results/shots/${testInfo.project.name}/demo-notice-${name}-${locale}-${size}.png`, animations: 'disabled' });
        await shot(place.name);
        const site = page.locator('main > footer');
        await expect(site).toHaveText(t.site);
        await site.scrollIntoViewIfNeeded();
        await wholeOnScreen(site);
        await shot(`${place.name}-foot`);
      });
    }
  }

  test(`a short page shows the site note without scrolling in ${locale}`, async ({ page }) => {
    await page.setViewportSize(SIZES.desktop);
    await serve(page, directory(PRESENTED));
    await page.goto(`/${locale}/business`);
    await expect(page.locator('.business-card')).toHaveCount(1);
    await wholeOnScreen(page.locator('main > footer'));
    expect(await page.locator('main').evaluate(node => node.scrollTop)).toBe(0);
  });

  for (const [size, viewport] of Object.entries(SIZES)) {
    test(`the brand choice marks a real business, in ${locale} on a ${size}`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      await serve(page, brands);
      await page.goto(`/${locale}/customize`);
      await page.locator('#bo-brand').click();
      await expect(page.getByRole('menuitemradio', { name: `Chronaq (${t.business})`, exact: true })).toBeVisible();
      await expect(page.getByRole('menuitemradio', { name: 'Sample Brand', exact: true })).toBeVisible();
      await page.screenshot({ path: `test-results/shots/${testInfo.project.name}/demo-notice-brand-choice-${locale}-${size}.png`, animations: 'disabled' });
    });
  }

  test(`a business outside the demo records carries no note in ${locale}`, async ({ page }) => {
    await serve(page, { ...directory(UNLISTED), ...services(UNLISTED), ...profile('dealer', UNLISTED), ...watch('dealer', UNLISTED) });
    for (const path of ['/business', `/services?business=${DEALER}`, `/sellers/${DEALER}`, '/watches/watch']) {
      await page.goto(`/${locale}${path}`);
      await expect(page.getByRole('heading', { name: UNLISTED, exact: true }).first()).toBeVisible();
      await expect(page.getByText(t.business, { exact: true })).toHaveCount(0);
    }
  });

  test(`a private seller carries no business note in ${locale}`, async ({ page }) => {
    // A family name that is also a listed business: a person is never marked.
    const person = 'Mouawad';
    await serve(page, { ...profile('private', person), ...watch('private', person) });
    await page.goto(`/${locale}/sellers/${DEALER}`);
    await expect(page.getByRole('heading', { name: locale === 'en' ? 'Private seller' : 'بائع فردي', exact: true })).toBeVisible();
    await expect(page.getByText(person)).toHaveCount(0);
    await expect(page.getByText(t.business, { exact: true })).toHaveCount(0);
    await page.goto(`/${locale}/watches/watch`);
    await expect(page.getByRole('region', { name: t.seller, exact: true }).getByRole('heading', { level: 3 })).toBeVisible();
    await expect(page.getByText(t.business, { exact: true })).toHaveCount(0);
  });
}
