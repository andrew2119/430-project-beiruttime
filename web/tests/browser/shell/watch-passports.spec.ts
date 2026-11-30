import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { chooseTheme, PREFERENCES } from '../fixtures/worst-case';
import en from '../../../features/passports/en.json';
import ar from '../../../features/passports/ar.json';

/**
 * Watch passports: a seller's own watches, the block on a watch page and the passport itself. One
 * watch carries a sample passport and every other one says it has none. Every size is set here,
 * because the phone project runs only its own named files.
 */

const NOW = new Date('2026-11-30T05:00:00Z');
const web = '/api/web/v1';
const id = (group: number, item: number) => `${group}d2c1b0a-9e8f-4a7b-8c6d-${String(item).padStart(12, '0')}`;
const SELLER = id(1, 1);
const [OMEGA, SEIKO, UNNAMED] = [id(2, 1), id(2, 2), id(2, 3)];
const PASSPORT = id(3, 1);
const SAMPLE_ISSUER = '2b7c1e0a-5d3f-5a86-9c41-7e2f0b6d4a5a';
const session = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: SELLER, email: 'seller@example.test', display_name: 'Test Seller' },
  principal: { actor: { subject_id: SELLER, session_id: 'session-1', organization_id: null }, roles: ['private_seller'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-1',
};
const listing = (listing_id: string, facts: Record<string, string>) => ({ id: listing_id, revision: 1, status: 'published', facts });
const listings = [
  listing(OMEGA, { brand: 'Omega', model: 'Speedmaster X-33', reference: '3291.50.00' }),
  listing(SEIKO, { brand: 'Seiko', model: '5 Automatic', reference: 'SNK809' }),
  listing(UNNAMED, { brand: '', model: '', reference: '' }),
];
const recorded = { watch_id: OMEGA, passport_id: PASSPORT, inspected_at: '2026-11-30T02:00:00Z', sample: true };
const signed = {
  key_id: id(4, 1), signature: 'A'.repeat(86),
  summary: {
    schema_version: 'passports.summary.v1', passport_id: PASSPORT, issuer_id: SAMPLE_ISSUER,
    inspected_at: recorded.inspected_at, issued_at: recorded.inspected_at, scope: 'independent_private_sale_inspection',
    watch_reference: id(5, 1), inspected_revision: 1, claim: 'historical_inspection_summary_only',
  },
};
const detail = {
  id: OMEGA, revision: 3, title: 'Omega Speedmaster X-33', brand: 'Omega', model: 'Speedmaster X-33', location: 'Beirut', sale_mode: 'fixed', sale_state: 'available',
  price: { amount: '4850.00', currency: 'USD' }, thumbnail: null, published_at: '2026-11-20T00:00:00Z', ends_at: null, demo: true, description: '',
  condition: 'Declared', included_items: [], modified: false, modified_parts: [], photos: [],
  seller: { id: id(6, 1), display_name: 'Boutique961', kind: 'dealer', city: 'Beirut', completed_sales: 0, joined_at: null },
  assurance: { kind: 'private_inspection', status: 'unavailable' }, history: [], history_revision: 1, history_next_cursor: null,
};

type Serve = { signedIn?: boolean; items?: unknown[]; passports?: unknown[] | 'down' };

/** Answers only the listed reads. A guest's session refresh is refused and anything else is an outage. */
async function serve(page: Page, { signedIn = true, items = listings, passports = [recorded] }: Serve = {}) {
  await page.clock.setFixedTime(NOW);
  const answers: Record<string, unknown> = {
    [`GET ${web}/catalog/v1/seller/listings`]: { items, next_cursor: null, counts: { draft: 0, published: items.length } },
    [`GET ${web}/trust/v1/passports/watches`]: passports === 'down' ? undefined : { items: passports },
    [`GET ${web}/catalog/v1/discovery/watches/${OMEGA}`]: detail,
    [`GET ${web}/catalog/v1/discovery/watches`]: { items: [], next_cursor: null, server_time: NOW.toISOString() },
  };
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const refresh = path === `${web}/identity/v1/accounts/refresh`;
    const open = path.startsWith(`${web}/catalog/v1/discovery/`) || path.startsWith(`${web}/trust/`);
    const body = refresh ? (signedIn ? session : undefined) : signedIn || open ? answers[`${request.method()} ${path}`] : undefined;
    const status = body !== undefined ? 200 : refresh ? 401 : 503;
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body ?? { error: { code: status === 401 ? 'unauthorized' : 'unavailable', request_id: 'watch-passports' } }) });
  });
  await page.route('**/passports/*/read', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'verified', document: signed }) }));
}

/** The screen as it opens, then the whole page on a screen tall enough to hold it. */
async function shoot(page: Page, testInfo: TestInfo, name: string, viewport: { width: number; height: number }) {
  const main = page.locator('main');
  expect(await main.evaluate(node => node.scrollWidth - node.clientWidth), 'nothing runs off the side').toBeLessThanOrEqual(1);
  const folder = `test-results/shots/${testInfo.project.name}`;
  await page.screenshot({ path: `${folder}/watch-passports-${name}.png`, animations: 'disabled' });
  const rest = await main.evaluate(node => node.scrollHeight - node.clientHeight);
  if (rest <= 0) return;
  await page.setViewportSize({ width: viewport.width, height: viewport.height + rest });
  await page.screenshot({ path: `${folder}/watch-passports-${name}-full.png`, animations: 'disabled' });
  await page.setViewportSize(viewport);
}

const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

for (const viewport of SCREENS) for (const { locale, theme } of PREFERENCES) test.describe(`${viewport.width} wide in ${locale} ${theme}`, () => {
  test.use({ viewport });
  const copy = locale === 'ar' ? ar : en;
  const tag = `${viewport.width}-${locale}-${theme}`;
  test.beforeEach(async ({ context, baseURL }) => { await chooseTheme(context, baseURL!, theme); });
  const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });

  test(`lists a seller's watches with the one sample passport, ${tag}`, async ({ page }, testInfo) => {
    await serve(page);
    await page.goto(`/${locale}/seller/records`);
    await expect(heading(page, copy.recordsTitle)).toBeVisible();
    const cards = page.locator('.passport-record');
    await expect(cards).toHaveCount(3);
    await expect(cards.getByText(copy.sample, { exact: true })).toHaveCount(1);
    await expect(cards.getByText(copy.noPassport, { exact: true })).toHaveCount(2);
    await expect(cards.nth(0).getByRole('link', { name: copy.open, exact: true })).toHaveAttribute('href', `/${locale}/passports/${PASSPORT}`);
    await shoot(page, testInfo, `records-${tag}`, viewport);
  });

  test(`says when there is nothing to list, when status cannot be read and when signed out, ${tag}`, async ({ page }, testInfo) => {
    await serve(page, { items: [] });
    await page.goto(`/${locale}/seller/records`);
    await expect(page.getByText(copy.noListings, { exact: true })).toBeVisible();
    await shoot(page, testInfo, `empty-${tag}`, viewport);
    await page.unrouteAll();
    await serve(page, { passports: 'down' });
    await page.reload();
    await expect(page.getByText(copy.statusUnknown, { exact: true })).toBeVisible();
    await expect(page.getByText(copy.noPassport, { exact: true })).toHaveCount(0);
    await shoot(page, testInfo, `unread-${tag}`, viewport);
    await page.unrouteAll();
    await serve(page, { signedIn: false });
    await page.reload();
    await expect(page.getByText(copy.signedOut, { exact: true })).toBeVisible();
    await shoot(page, testInfo, `guest-${tag}`, viewport);
  });

  test(`shows the passport block on a watch page, ${tag}`, async ({ page }, testInfo) => {
    await serve(page, { signedIn: false });
    await page.goto(`/${locale}/watches/${OMEGA}`);
    const block = page.locator('.passport-watch');
    await expect(block.getByText(copy.sample, { exact: true })).toBeVisible();
    await block.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/shots/${testInfo.project.name}/watch-passports-watch-${tag}.png`, animations: 'disabled' });
    await page.unrouteAll();
    await serve(page, { signedIn: false, passports: [] });
    await page.reload();
    await expect(block.getByText(copy.noPassport, { exact: true })).toBeVisible();
    await block.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/shots/${testInfo.project.name}/watch-passports-watch-none-${tag}.png`, animations: 'disabled' });
  });

  test(`marks the sample on the passport itself, ${tag}`, async ({ page }, testInfo) => {
    await serve(page, { signedIn: false });
    await page.goto(`/${locale}/passports/${PASSPORT}`);
    await expect(heading(page, copy.title)).toBeVisible();
    await expect(page.getByText(copy.sampleNote, { exact: true })).toBeVisible();
    await shoot(page, testInfo, `passport-${tag}`, viewport);
  });
});
