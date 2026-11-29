import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/identity/ar.json';
import en from '../../../features/identity/en.json';

/**
 * Every page that acts for a business uses the same picker. It names each business, never its
 * reference; it offers Myself wherever a person may also act for themselves; seller pages call it
 * "Selling as". With a single business it is hidden where Myself is not offered, and otherwise starts
 * on that business.
 */
const COPY = { en, ar } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const BUSINESSES = [
  { id: '7c2e9a4b-1d3f-4b6a-8e5c-2f9d0a1b3c4e', name: 'Maison Haddad Watches' },
  { id: '2a1b0c9d-8e7f-4a6b-9c5d-4e3f2a1b0c9d', name: 'Atelier Khoury Horlogerie' },
] as const;
const PERMISSIONS = ['business.stock.write', 'identity.listings.publish', 'business.staff.manage', 'business.jobs.write'];
/** Empty answers for the pages' own reads, so each page shows its picker rather than a sign-in wall. */
const NO_WATCHES = { items: [], next_cursor: null, counts: { draft: 0, publication_pending: 0, published: 0 } };
const PAGE_READS: readonly [string, unknown][] = [
  ['/api/web/v1/catalog/v1/seller/listings', NO_WATCHES],
  ['/api/web/v1/communications/v1/seller/workspace', {
    listings: { status: 'available', data: NO_WATCHES }, bids: { status: 'available', data: { items: [] } },
    sales: { status: 'available', data: { items: [] } }, payout: { status: 'not_started', reason: '' },
  }],
  ['/api/web/v1/identity/v1/private-seller/applications/me', { application: null }],
  ['/api/web/v1/pricing/v1/repair-quotes', { items: [], page: 1, page_size: 20, total: 0 }],
];

/** Each page with the picker, whether it is a seller page, and whether Myself is a choice there. */
const ROUTES = [
  { route: '/seller/dashboard', selling: true, myself: true },
  { route: '/seller/listings', selling: true, myself: true },
  { route: '/seller/auctions', selling: true, myself: true },
  { route: '/seller/withdrawals', selling: true, myself: true },
  { route: '/business/membership', selling: false, myself: false },
  { route: '/repair-quotes', selling: false, myself: true },
  { route: '/brand-quotes', selling: false, myself: true },
] as const;

function session(count: number) {
  const held = BUSINESSES.slice(0, count);
  return {
    access_token: 'sample-access', token_type: 'Bearer', expires_in: 300,
    account: { id: ACCOUNT, email: 'rami.haddad@example.com', display_name: 'Rami Haddad' },
    principal: {
      actor: { subject_id: ACCOUNT, session_id: 'sample-session', organization_id: null },
      roles: ['private_seller'], permissions: ['identity.listings.publish'], organizations: held.map((business) => business.id),
      organization_grants: held.map((business) => ({ organization_id: business.id, roles: ['business_owner'], permissions: PERMISSIONS })),
    },
    access_fingerprint: `sample-member-of-${count}`,
  };
}

for (const { locale, theme } of PREFERENCES) {
  for (const { route, selling, myself } of ROUTES) {
    test.describe(`the acting-for picker on ${route} in ${locale} ${theme}`, () => {
      const t = COPY[locale], label = selling ? t.sellingAs : t.actingFor;

      test.beforeEach(async ({ page, context, baseURL }) => {
        await chooseTheme(context, baseURL!, theme);
        for (const business of BUSINESSES)
          await answerWith(page, `/api/web/v1/service-operations/v1/directory/businesses/${business.id}`, { display_name: business.name });
        for (const [path, body] of PAGE_READS) await answerWith(page, path, body);
      });

      test('names every business and offers Myself where it applies', async ({ page }) => {
        await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', session(2));
        await page.goto(localePath(locale, route));
        const picker = page.getByRole('combobox', { name: label });
        await expect(picker).toBeVisible();
        for (const business of BUSINESSES) await expect(picker).not.toContainText(business.id);
        await picker.click();
        const names = [...(myself ? [t.myself] : []), ...BUSINESSES.map((business) => business.name)];
        await expect(page.getByRole('option')).toHaveCount(names.length);
        await expect(page.getByRole('option')).toContainText(names);
        await page.keyboard.press('Escape');
      });

      test(myself ? 'starts on the only business' : 'is hidden with a single business', async ({ page }) => {
        await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', session(1));
        await page.goto(localePath(locale, route));
        const picker = page.getByRole('combobox', { name: label });
        if (myself) await expect(picker).toContainText(BUSINESSES[0].name);
        else {
          await expect(page.locator('main')).toBeVisible();
          await expect(picker).toHaveCount(0);
        }
        await expect(page.locator('main')).not.toContainText(BUSINESSES[0].id);
      });
    });
  }
}
