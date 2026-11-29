import { expect, test, type Page } from '@playwright/test';
import { chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/listing-editor/ar.json';
import en from '../../../features/listing-editor/en.json';

/**
 * A guest on the seller pages sees only the way in. My listings offers sign-in, never a "Create a listing"
 * that cannot work before signing in; the seller workspace shows the sign-in wall alone, with no panel
 * claiming a service is unavailable when the guest simply is not signed in.
 */
const COPY = { en, ar } as const;
const API = '/api/web/v1';

/** Nobody is signed in, and every other read is an outage, so a panel that leaks through would say so. */
async function asGuest(page: Page) {
  await page.route('**/api/**', (route) => {
    const guest = new URL(route.request().url()).pathname === `${API}/identity/v1/accounts/refresh`;
    return route.fulfill({
      status: guest ? 401 : 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: guest ? 'unauthorized' : 'unavailable', request_id: 'guest-check' } }),
    });
  });
}

for (const { locale, theme } of PREFERENCES) {
  test.describe(`the seller pages for a guest in ${locale} ${theme}`, () => {
    const t = COPY[locale];

    test.beforeEach(async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, theme);
      await asGuest(page);
    });

    test('My listings offers sign-in and no listing to create', async ({ page }) => {
      await page.goto(localePath(locale, '/seller/listings'));
      const main = page.locator('main');
      await expect(main.getByRole('link', { name: t.signIn })).toBeVisible();
      await expect(main.getByText(t.newListing, { exact: true })).toHaveCount(0);
      await expect(main.getByText(t.newListingShort, { exact: true })).toHaveCount(0);
      await expect(main.getByText(t.dashboard, { exact: true })).toHaveCount(0);
    });

    test('the seller workspace shows only the sign-in wall', async ({ page }) => {
      await page.goto(localePath(locale, '/seller/dashboard'));
      const main = page.locator('main');
      await expect(main.getByRole('link', { name: t.signIn })).toBeVisible();
      await expect(main.getByText(t.unavailable)).toHaveCount(0);
      await expect(main.getByText(t.currentBids, { exact: true })).toHaveCount(0);
      await expect(main.getByText(t.listings, { exact: true })).toHaveCount(0);
    });
  });
}
