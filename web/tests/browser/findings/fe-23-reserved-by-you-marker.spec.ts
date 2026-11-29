import { expect, test, type Page } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';
import { openAtRest } from '../visual/at-rest';

/** A signed-in buyer sees their own hold on the card, with the Beirut deadline and the way to pay. */
const identity = '/api/web/v1/identity/v1/accounts';
async function signInBuyer(page: Page) {
  const principal = { actor: { subject_id: 'buyer-1', session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] };
  const session = { access_token: 'browser-test-only', token_type: 'Bearer', expires_in: 3600, account: { id: 'buyer-1', email: 'buyer@example.invalid', display_name: 'Sample buyer' }, principal, access_fingerprint: 'buyer-test' };
  await page.route((url) => url.pathname === `${identity}/refresh`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(session) }));
  await page.route((url) => url.pathname === `${identity}/me`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(session.account) }));
  await page.route((url) => url.pathname === '/api/web/v1/communications/v1/buyer-workspace', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
    reservations: { state: 'available', next_cursor: null, items: [{ reservation_id: 'hold 1', listing_id: 'watch-2', state: 'awaiting_payment', total_minor: 420000, currency: 'USD', expires_at: '2026-12-24T16:00:00Z', is_demo: false }] },
  }) }));
}
for (const locale of ['en', 'ar'] as const) {
  test(`a card the buyer holds says so and links to payment (${locale})`, async ({ page }) => {
    await signInBuyer(page);
    await serveCatalog(page, [listing(1), listing(2)]);
    await openAtRest(page, `/${locale}/watches`);
    const held = page.locator('.discovery-listing').nth(1).locator('.discovery-listing-foot a');
    await expect(held).toHaveAttribute('href', `/${locale}/checkout/hold%201`);
    await expect(held).toContainText(locale === 'en' ? 'Reserved by you · pay by' : 'محجوزة لك');
    await expect(held).toContainText(locale === 'en' ? '(Beirut)' : 'بتوقيت بيروت');
    await expect(page.locator('.discovery-listing').nth(0).locator('.discovery-listing-foot a')).toHaveCount(0);
  });
}
test('a signed-out visitor sees no hold marker', async ({ page }) => {
  await serveCatalog(page, [listing(1), listing(2)]);
  await openAtRest(page, '/en/watches');
  await expect(page.locator('.discovery-listing-foot a')).toHaveCount(0);
  await expect(page.locator('.discovery-reserved')).toHaveCount(0);
});
test('a held watch outside the results is still named, priced and payable', async ({ page }) => {
  await signInBuyer(page);
  await serveCatalog(page, [listing(1), listing(2)], {
    list: () => ({ status: 200, body: { items: [listing(1)], next_cursor: null, total: 1, server_time: new Date().toISOString() } }),
  });
  await openAtRest(page, '/en/watches');
  const held = page.locator('.discovery-reserved .discovery-held');
  await expect(held.getByRole('link', { name: 'Steel diver 2' })).toHaveAttribute('href', '/en/watches/watch-2');
  await expect(held).toContainText('4,200.00 USD');
  await expect(held.getByRole('link', { name: /Reserved by you/ })).toHaveAttribute('href', '/en/checkout/hold%201');
});
