import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { chooseTheme, PREFERENCES } from '../fixtures/worst-case';
import { copy as saved } from '../../../features/saved-watches/copy';
import { copy as follows } from '../../../features/seller-follows/copy';
import { serveSellerPage } from '../fixtures/seller-page';
import { en as searchesEn, ar as searchesAr } from '../../../features/saved-searches/copy';

/**
 * A buyer's three private lists: saved watches, saved searches and followed sellers, and the card
 * on a watch page that saves a watch and follows its seller. Every size is set here, because the
 * phone project runs only its own named files.
 */

const NOW = new Date('2026-11-28T10:00:00Z');
const web = '/api/web/v1', api = `${web}/communications/v1`;
const id = (group: number, item: number) => `${group}d2c1b0a-9e8f-4a7b-8c6d-${String(item).padStart(12, '0')}`;
const BUYER = id(1, 1);
const [OMEGA, SEIKO, SOLD] = [id(2, 1), id(2, 2), id(2, 3)];
const [DEALER, PERSON, GONE] = [id(3, 1), id(3, 2), id(3, 3)];
const session = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: BUYER, email: 'buyer@example.test', display_name: 'Test Buyer' },
  principal: { actor: { subject_id: BUYER, session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-1',
};

const watch = (watch_id: string, over: Record<string, unknown>) => ({
  watch_id, revision: 1, saved: true, alerts: [] as string[], status: 'available', title: null, price_minor: null, currency: 'USD',
  sale_mode: 'fixed', sale_state: 'available', ends_at: null, image: null, seller: null, demo: true, current: true, ...over,
});
const photo = (name: string, alt: string) => ({ url: `/demo/watches/${name}.jpg`, alt, alt_ar: alt });
const watches = [
  watch(OMEGA, { title: 'Omega Speedmaster X-33', price_minor: 485000, alerts: ['price', 'sold'], seller: 'Boutique961', image: photo('omega-x33-mars', 'Omega Speedmaster X-33') }),
  watch(SEIKO, { title: 'Seiko 5 Automatic', price_minor: 21000, alerts: ['bid', 'ending'], sale_mode: 'auction', ends_at: '2026-12-02T18:00:00Z', seller: 'Sample Dealer', image: photo('seiko-5', 'Seiko 5 Automatic') }),
  watch(SOLD, { title: 'Seiko automatic, 21 jewels', price_minor: 12000, alerts: ['sold'], status: 'sold', sale_state: 'sold', image: photo('seiko-automatic-21-jewels', 'Seiko automatic, 21 jewels') }),
];
const alerts = [
  { id: id(4, 1), watch_id: OMEGA, kind: 'price', title: 'Omega Speedmaster X-33', detail: { from_minor: 520000, to_minor: 485000 }, sample: true, event_time: '2026-11-28T08:30:00Z', read: false, revision: 1 },
  { id: id(4, 2), watch_id: SOLD, kind: 'sold', title: 'Seiko automatic, 21 jewels', detail: {}, sample: true, event_time: '2026-11-27T15:00:00Z', read: true, revision: 2 },
];

const criteria = (over: Record<string, unknown>) => ({ q: '', brand: '', model: '', location: '', min_minor: null, max_minor: null, currency: 'USD', sale_mode: '', sort: 'newest', ...over });
const searches = [
  { id: id(5, 1), revision: 1, name: 'Omega in Beirut', criteria: criteria({ brand: 'Omega', location: 'Beirut', max_minor: 600000 }), alerts_enabled: true, state: 'saved', created_at: '2026-11-26T10:00:00Z' },
  { id: id(5, 2), revision: 1, name: 'Every new watch', criteria: criteria({}), alerts_enabled: false, state: 'saved', created_at: '2026-11-25T10:00:00Z' },
];
const matches = [
  { id: id(6, 1), subscription_id: id(5, 1), listing_id: OMEGA, watch_id: OMEGA, source_revision: 1, event_time: '2026-11-28T07:00:00Z', sample: true, read: false, cleared: false, revision: 1 },
];

const sellers = [
  { seller_id: DEALER, following: true, alerts_enabled: true, revision: 1, name: 'Boutique961', kind: 'dealer' },
  { seller_id: PERSON, following: true, alerts_enabled: false, revision: 3, name: 'Sample private seller', kind: 'private' },
  { seller_id: GONE, following: true, alerts_enabled: false, revision: 2, name: null, kind: null },
];
const publications = [
  { id: id(7, 1), watch: OMEGA, seller_id: DEALER, title: 'Omega Speedmaster X-33', seller_name: 'Boutique961', occurred: '2026-11-28T06:00:00Z', sample: true, read_at: null, cleared_at: null, notice_revision: 1 },
];

const detail = {
  id: OMEGA, revision: 3, title: 'Omega Speedmaster X-33', brand: 'Omega', model: 'Speedmaster X-33', location: 'Beirut', sale_mode: 'fixed', sale_state: 'available',
  price: { amount: '4850.00', currency: 'USD' }, thumbnail: null, published_at: '2026-11-20T00:00:00Z', ends_at: null, demo: true, description: '',
  condition: 'Declared', included_items: [], modified: false, modified_parts: [], photos: [],
  seller: { id: DEALER, display_name: 'Boutique961', kind: 'dealer', city: 'Beirut', completed_sales: 0, joined_at: null },
  assurance: { kind: 'private_inspection', status: 'unavailable' }, history: [], history_revision: 1, history_next_cursor: null,
};

const list = (items: unknown[]) => ({ items, total: items.length, offset: 0, limit: 20 });
const answers: Record<string, unknown> = {
  [`GET ${api}/saved-watches`]: list(watches),
  [`GET ${api}/saved-watches/alerts`]: { ...list(alerts), unread: 1, limit: 10 },
  [`GET ${api}/saved-watches/${OMEGA}`]: { watch_id: OMEGA, revision: 1, saved: true, alerts: ['price'], ending_since_revision: null, alert_subscriptions: {} },
  [`GET ${api}/saved-searches`]: list(searches),
  [`GET ${api}/saved-searches/notices`]: list(matches),
  [`GET ${api}/seller-follows`]: { items: sellers, total: sellers.length, page: 0, page_size: 50 },
  [`GET ${api}/seller-follows/notices`]: { items: publications, total: 1, unread: 1, page: 0, page_size: 50 },
  [`GET ${api}/seller-follows/sellers/${DEALER}`]: sellers[0],
  [`GET ${web}/catalog/v1/discovery/watches/${OMEGA}`]: detail,
  [`GET ${web}/catalog/v1/discovery/watches`]: { items: [], next_cursor: null, server_time: NOW.toISOString() },
};

/** Both followed sellers have their page under their own account. */
const sellerPage = (path: string, asked: URLSearchParams) => {
  if (path !== `${web}/identity/v1/public-seller-pages`) return undefined;
  const account = asked.get('account');
  const found = account === DEALER || account === PERSON;
  return { schema_version: 'public-seller-page.v1', page: found ? 'account' : null, id: found ? account : null };
};

/** Answers only the listed reads. A guest's session refresh is refused and anything else is an outage. */
async function serve(page: Page, signedIn: boolean) {
  await page.clock.setFixedTime(NOW);
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    const refresh = path === `${web}/identity/v1/accounts/refresh`;
    const body = refresh ? (signedIn ? session : undefined) : signedIn || path.startsWith(`${web}/catalog/`) ? answers[`${request.method()} ${path}`] ?? sellerPage(path, url.searchParams) : undefined;
    const status = body !== undefined ? 200 : refresh ? 401 : 503;
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body ?? { error: { code: status === 401 ? 'unauthorized' : 'unavailable', request_id: 'saved-lists' } }) });
  });
}

/** The screen as it opens, then the whole page on a screen tall enough to hold it. */
async function shoot(page: Page, testInfo: TestInfo, name: string, viewport: { width: number; height: number }) {
  const main = page.locator('main');
  expect(await main.evaluate(node => node.scrollWidth - node.clientWidth), 'nothing runs off the side').toBeLessThanOrEqual(1);
  const folder = `test-results/shots/${testInfo.project.name}`;
  await page.screenshot({ path: `${folder}/saved-lists-${name}.png`, animations: 'disabled' });
  const rest = await main.evaluate(node => node.scrollHeight - node.clientHeight);
  if (rest <= 0) return;
  await page.setViewportSize({ width: viewport.width, height: viewport.height + rest });
  await page.screenshot({ path: `${folder}/saved-lists-${name}-full.png`, animations: 'disabled' });
  await page.setViewportSize(viewport);
}

const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

for (const viewport of SCREENS) for (const { locale, theme } of PREFERENCES) test.describe(`${viewport.width} wide in ${locale} ${theme}`, () => {
  test.use({ viewport });
  const s = saved[locale], f = follows[locale], q = locale === 'ar' ? searchesAr : searchesEn;
  const tag = `${viewport.width}-${locale}-${theme}`;
  test.beforeEach(async ({ context, baseURL }) => { await chooseTheme(context, baseURL!, theme); });

  test(`keeps saved watches with their alerts and marks the sold one, ${tag}`, async ({ page }, testInfo) => {
    await serve(page, true);
    await page.goto(`/${locale}/saved`);
    await expect(page.getByRole('heading', { level: 1, name: s.title })).toBeVisible();
    const cards = page.locator('article.saved-item');
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0).getByRole('checkbox', { name: s.price, exact: true })).toBeChecked();
    await expect(cards.nth(0).getByRole('checkbox', { name: s.bid, exact: true })).toHaveCount(0);
    await expect(cards.nth(1).getByRole('checkbox', { name: s.ending, exact: true })).toBeChecked();
    await expect(cards.nth(2).getByText(s.soldNote, { exact: true })).toBeVisible();
    await expect(cards.nth(2).getByRole('checkbox')).toHaveCount(0);
    await shoot(page, testInfo, `saved-${tag}`, viewport);
    const sent = page.waitForRequest(request => request.method() === 'PUT' && new URL(request.url()).pathname === `${api}/saved-watches/${OMEGA}`);
    await cards.nth(0).getByRole('button', { name: s.remove, exact: true }).click();
    expect((await sent).postDataJSON()).toMatchObject({ saved: false, alerts: [], expected_revision: 1 });
  });

  test(`lists saved searches and their new matches, ${tag}`, async ({ page }, testInfo) => {
    await serve(page, true);
    await page.goto(`/${locale}/saved-searches`);
    await expect(page.getByRole('heading', { level: 1, name: q.title })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Omega in Beirut' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Every new watch' })).toBeVisible();
    await shoot(page, testInfo, `searches-${tag}`, viewport);
    await page.getByRole('radio', { name: q.notices, exact: true }).click();
    await expect(page.getByText(q.notified, { exact: true })).toBeVisible();
    await expect(page.getByText(q.sample, { exact: true })).toBeVisible();
    await shoot(page, testInfo, `search-matches-${tag}`, viewport);
  });

  test(`lists followed sellers with their notices, ${tag}`, async ({ page }, testInfo) => {
    await serve(page, true);
    await page.goto(`/${locale}/following`);
    await expect(page.getByRole('heading', { level: 1, name: f.title })).toBeVisible();
    await expect(page.locator('article.saved-item')).toHaveCount(3);
    await expect(page.getByText(f.unnamed, { exact: true })).toBeVisible();
    await shoot(page, testInfo, `following-${tag}`, viewport);
    const sent = page.waitForRequest(request => request.method() === 'PUT' && new URL(request.url()).pathname === `${api}/seller-follows`);
    await page.locator('article.saved-item').nth(0).getByRole('button', { name: f.unfollow, exact: true }).click();
    expect((await sent).postDataJSON()).toMatchObject({ seller_id: DEALER, following: false, expected_revision: 1 });
  });

  test(`offers saving and following on a watch page, ${tag}`, async ({ page }, testInfo) => {
    await serve(page, true);
    await page.goto(`/${locale}/watches/${OMEGA}`);
    const card = page.locator('section.saved-item');
    await expect(card.getByRole('button', { name: s.unsave, exact: true })).toBeEnabled();
    await expect(card.getByRole('button', { name: f.unfollow, exact: true })).toBeEnabled();
    await expect(card.getByRole('link', { name: s.viewSaved, exact: true })).toHaveAttribute('href', `/${locale}/saved`);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/shots/${testInfo.project.name}/saved-lists-watch-card-${tag}.png`, animations: 'disabled' });
  });

  test(`asks a guest to sign in on each list, ${tag}`, async ({ page }, testInfo) => {
    await serve(page, false);
    for (const [path, title] of [['saved', s.signIn], ['saved-searches', q.signin], ['following', f.signIn]] as const) {
      const response = await page.goto(`/${locale}/${path}`);
      expect(response?.status()).toBe(200);
      if (path === 'saved-searches') await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
      else await expect(page.getByText(title, { exact: true })).toBeVisible();
      await shoot(page, testInfo, `guest-${path}-${tag}`, viewport);
    }
  });
});

/** A follow keeps the listing account; a shop's page is under the business on some records and under that account on others. */
const SHOP = '5a39864f-1ad9-5383-9a7b-d4f2e2425f0e';
for (const viewport of SCREENS) for (const locale of ['en', 'ar'] as const) for (const shape of ['under-business', 'under-person'] as const) {
  test(`the followed seller link opens the page that exists, ${shape} ${viewport.width} ${locale}`, async ({ page }, testInfo) => {
    const published = shape === 'under-business' ? SHOP : DEALER;
    await page.setViewportSize(viewport);
    await serve(page, true);
    await serveSellerPage(page, published, 'Boutique961', 'dealer');
    await page.route(url => url.pathname === `${web}/catalog/v1/discovery/watches`, route => route.fulfill({ json: { items: new URL(route.request().url()).searchParams.get('seller_id') === DEALER ? [{ id: OMEGA }] : [], next_cursor: null, server_time: NOW.toISOString() } }));
    await page.route(url => url.pathname === `${web}/catalog/v1/discovery/watches/${OMEGA}`, route => route.fulfill({ json: { ...detail, seller: { ...detail.seller, profile_id: SHOP } } }));
    await page.goto(`/${locale}/following`);
    const link = page.locator('article.saved-item').filter({ hasText: 'Boutique961' }).getByRole('link', { name: follows[locale].view, exact: true });
    await expect(link).toHaveAttribute('href', `/${locale}/sellers/${published}`);
    await link.scrollIntoViewIfNeeded();
    const folder = `test-results/shots/${testInfo.project.name}`;
    await page.screenshot({ path: `${folder}/seller-link-${shape}-following-${locale}-${viewport.width}.png` });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/sellers/${published}`));
    await expect(page.locator('#main-content').getByText('Boutique961').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    const address = new URL(page.url());
    expect(`${address.pathname}${address.search}`, 'the seller address carries nothing after it').toBe(`/${locale}/sellers/${published}`);
    await page.screenshot({ path: `${folder}/seller-link-${shape}-following-page-${locale}-${viewport.width}.png`, fullPage: true });
  });
}
