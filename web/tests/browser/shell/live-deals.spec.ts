import { expect, test, type Page } from '@playwright/test';
import { chooseTheme, PREFERENCES } from '../fixtures/worst-case';

/**
 * Live deals on the demo site: while one sample tab is open, what another person does arrives as a
 * pop-up with a button that opens it. An ordinary tab reads none of this. Every request is answered
 * here, so nothing reaches the services.
 */

const api = '/api/web/v1';
const STAFF = '7d2f5e3a-4c6b-4d8e-8f2a-3b4c5d6e7f8a', ORG = '8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b';
const KARIM = 'f45cd555-8b5c-5a27-905c-1fd480191ca6', WATCH = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const staff = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: STAFF, email: 'person@example.test', display_name: 'Test Person' },
  principal: {
    actor: { subject_id: STAFF, session_id: 'session-1', organization_id: null }, roles: ['dealer'], permissions: [], organizations: [ORG],
    organization_grants: [{ organization_id: ORG, roles: ['dealer'], permissions: ['identity.listings.publish'] }],
  },
  access_fingerprint: `fingerprint-${STAFF}`,
};
const offerOf = (id: string, price_minor: number) => ({
  id, listing_id: WATCH, listing_revision: 1, revision: 1, buyer_id: KARIM, seller_id: STAFF,
  organization_id: ORG, state: 'open', expires_at: '2027-01-01T00:00:00Z', quote: { price_minor, currency: 'USD' }, order_id: null,
});
/** One offer that is already there when the tab opens, and two that arrive later. */
const EARLIER = offerOf('3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f', 100_000);
const offer = offerOf('2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e', 420_000);
const NEXT = offerOf('4d5e6f7a-8b9c-4d0e-9f1a-3b4c5d6e7f8a', 450_000);
const detail = { listing_id: WATCH, brand: 'Omega', model: 'Seamaster', seller: { display_name: 'Watch Me Lebanon', kind: 'dealer' } };

const COPY = {
  en: {
    title: 'Karim wants to make a deal: 4,200.00 USD offer on your Omega Seamaster', business: 'Watch Me Lebanon (Demo profile, not affiliated)',
    action: 'Open offers', dismiss: 'Dismiss notification',
  },
  ar: { title: 'طلب صفقة من', business: 'Watch Me Lebanon (ملف تجريبي، بلا ارتباط رسمي)', action: 'فتح العروض', dismiss: 'أغلق الإشعار' },
} as const;

/** Every read the watcher could make for this account. */
const WATCHED = ['/communications/v1/inbox', '/pricing/v1/offers', '/orders/v1/orders', '/catalog/v1/seller/listings'];

/** Signs the staff member in and answers the watcher's reads. A later offer exists only once
 * `arrive` has brought it. `reads` counts how often the shop's offers were asked for, and
 * `watched` every read the watcher could make. */
async function serve(page: Page) {
  const offers = [EARLIER];
  const seen = { reads: 0, watched: 0, arrive: (next: typeof offer) => { offers.unshift(next); } };
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), key = `${request.method()} ${url.pathname}`;
    const shop = url.searchParams.get('organization_id') === ORG;
    if (key === `GET ${api}/pricing/v1/offers` && shop) seen.reads++;
    if (WATCHED.some(path => url.pathname === `${api}${path}`)) seen.watched++;
    const body = key === `POST ${api}/identity/v1/accounts/refresh` ? staff
      : key === `GET ${api}/communications/v1/inbox` ? { items: [], unread_count: 0, total_count: 0, next_cursor: null }
      : key === `GET ${api}/pricing/v1/offers` && shop ? { items: offers }
      : key === `GET ${api}/catalog/v1/seller/listings` && shop ? { items: [], next_cursor: null, counts: {} }
      : key === `GET ${api}/catalog/v1/discovery/watches/${WATCH}` ? detail
      : null;
    await route.fulfill({
      status: body ? 200 : 503, contentType: 'application/json',
      body: JSON.stringify(body ?? { error: { code: 'unavailable', request_id: 'support-test' } }),
    });
  });
  return seen;
}

const sampleTab = (page: Page) => page.addInitScript(() => sessionStorage.setItem('bt-sample-tab', 'demo:staff'));

/** Waits for two more reads of the offers, so that at least one whole read has been handled. */
async function anotherPass(seen: { reads: number }) {
  const reads = seen.reads;
  await expect.poll(() => seen.reads, { timeout: 20_000 }).toBeGreaterThanOrEqual(reads + 2);
}

for (const { locale, theme } of PREFERENCES) {
  const copy = COPY[locale];
  test(`a new offer pops up once in the open sample tab and opens the offers in ${locale} ${theme}`, async ({ page, context, baseURL }, testInfo) => {
    test.slow();
    await chooseTheme(context, baseURL!, theme);
    await sampleTab(page);
    const seen = await serve(page);
    await page.goto(`/${locale}/about`);
    const popup = page.locator('[data-sonner-toast]');
    await anotherPass(seen);
    await expect(popup, 'what already existed stays quiet').toHaveCount(0);

    seen.arrive(offer);
    await expect(popup).toHaveCount(1, { timeout: 15_000 });
    await expect(popup).toContainText(copy.title);
    await expect(popup).toContainText(copy.business);
    await expect(popup).toContainText('Omega Seamaster');
    await testInfo.attach(`live-deal-${locale}-${theme}`, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });

    await popup.getByRole('button', { name: copy.dismiss }).click();
    await expect(popup).toHaveCount(0);
    await anotherPass(seen);
    await expect(popup, 'one offer pops up once').toHaveCount(0);
    await page.reload();
    await anotherPass(seen);
    await expect(popup, 'a reload repeats nothing').toHaveCount(0);

    seen.arrive(NEXT);
    await expect(popup).toHaveCount(1, { timeout: 15_000 });
    await expect(popup).toContainText(copy.business);
    await popup.getByRole('button', { name: copy.action }).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/offers\\?organization_id=${ORG}$`));
  });
}

test('the pop-up fits a phone screen', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await sampleTab(page);
  const seen = await serve(page);
  await page.goto('/en/about');
  await anotherPass(seen);
  seen.arrive(offer);
  const popup = page.locator('[data-sonner-toast]');
  await expect(popup).toContainText(COPY.en.title, { timeout: 15_000 });
  await expect(popup.getByRole('button', { name: COPY.en.action })).toBeInViewport({ ratio: 1 });
  await expect.poll(() => popup.evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.left >= 0 && box.right <= window.innerWidth && node.scrollWidth <= node.clientWidth + 1;
  })).toBe(true);
  await testInfo.attach('live-deal-phone', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
});

for (const [name, marker] of [['an ordinary tab', null], ['a tab with any other note', 'demo:visitor']] as const) {
  test(`${name} reads nothing for pop-ups`, async ({ page }) => {
    if (marker) await page.addInitScript(value => sessionStorage.setItem('bt-sample-tab', value), marker);
    const seen = await serve(page);
    await page.goto('/en/about');
    await expect(page.locator('.bt-shell-rail .bt-profile-name')).toHaveText('Test Person');
    // Longer than one watching pause, so a watcher that had started would have read.
    await page.waitForTimeout(4000);
    expect(seen.watched).toBe(0);
  });
}
