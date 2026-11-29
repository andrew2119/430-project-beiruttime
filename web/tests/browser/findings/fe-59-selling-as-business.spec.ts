import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import identityAr from '../../../features/identity/ar.json';
import identityEn from '../../../features/identity/en.json';
import listingAr from '../../../features/listing-editor/ar.json';
import listingEn from '../../../features/listing-editor/en.json';

/**
 * A business member chooses who they sell as once. The choice is written into the address, kept when
 * they move from the workspace to My listings and after a reload, and choosing Myself is kept the same
 * way. The listing editor names the business the watch will be listed by.
 */
const IDENTITY = { en: identityEn, ar: identityAr } as const;
const LISTING = { en: listingEn, ar: listingAr } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const BUSINESS = '7c2e9a4b-1d3f-4b6a-8e5c-2f9d0a1b3c4e';
const BUSINESS_NAME = 'Maison Haddad Watches';
const LISTING_ID = '3b9e1d7c-2a4f-4c86-9e15-8d7f6a5b4c32';
const LISTINGS = '/api/web/v1/catalog/v1/seller/listings';
const EMPTY = { items: [], next_cursor: null, counts: { draft: 0, publication_pending: 0, published: 0 } };

const SESSION = {
  access_token: 'sample-access', token_type: 'Bearer', expires_in: 300,
  account: { id: ACCOUNT, email: 'rami.haddad@example.com', display_name: 'Rami Haddad' },
  principal: {
    actor: { subject_id: ACCOUNT, session_id: 'sample-session', organization_id: null },
    roles: ['private_seller'], permissions: ['identity.listings.publish'], organizations: [BUSINESS],
    organization_grants: [{ organization_id: BUSINESS, roles: ['business_seller'], permissions: ['business.stock.write', 'identity.listings.publish'] }],
  },
  access_fingerprint: 'sample-business-member',
};

const DRAFT = {
  id: LISTING_ID, revision: 2, status: 'draft', seller_type: 'dealer', seller_label: BUSINESS_NAME,
  physical_watch_id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', is_demo: false, is_hidden: false,
  facts: {
    brand: 'Omega', model: 'Speedmaster Professional Moonwatch', reference: '310.30.42.50.01.001', year: 2021,
    condition: 'Excellent', component_wear: {}, location: 'Beirut', included: [], no_documents: false, modified: false,
    modifications: [], ownership_confirmed: true, sale_mode: 'fixed_price', currency: 'USD', price_minor: 650000,
  },
  photo_ids: [], cover_id: null, published_at: null, updated_at: '2026-11-20T08:15:00Z', rules_version: null, fee_snapshot: null,
};

for (const { locale, theme } of PREFERENCES) {
  test.describe(`selling as a business in ${locale} ${theme}`, () => {
    const id = IDENTITY[locale], t = LISTING[locale];

    test.beforeEach(async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, theme);
      await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
      await answerWith(page, `/api/web/v1/service-operations/v1/directory/businesses/${BUSINESS}`, { display_name: BUSINESS_NAME });
      await answerWith(page, LISTINGS, EMPTY);
      await answerWith(page, '/api/web/v1/communications/v1/seller/workspace', {
        listings: { status: 'available', data: EMPTY }, bids: { status: 'available', data: { items: [] } },
        sales: { status: 'available', data: { items: [] } }, payout: { status: 'not_started', reason: '' },
      });
      await answerWith(page, '/api/web/v1/identity/v1/private-seller/applications/me', { application: null });
      await answerWith(page, `${LISTINGS}/${LISTING_ID}`, DRAFT);
      await answerWith(page, `${LISTINGS}/${LISTING_ID}/media`, { items: [] });
    });

    test('the business is chosen, written into the address and kept between pages', async ({ page }) => {
      await page.goto(localePath(locale, '/seller/dashboard'));
      const picker = page.getByRole('combobox', { name: id.sellingAs });
      await expect(picker).toContainText(BUSINESS_NAME);
      await expect(page).toHaveURL(new RegExp(`organization_id=${BUSINESS}`));
      await page.goto(localePath(locale, '/seller/listings'));
      await expect(page.getByRole('combobox', { name: id.sellingAs })).toContainText(BUSINESS_NAME);
      await expect(page).toHaveURL(new RegExp(`organization_id=${BUSINESS}`));
      await page.reload();
      await expect(page.getByRole('combobox', { name: id.sellingAs })).toContainText(BUSINESS_NAME);
    });

    test('a member who may not sell personally is not offered Myself', async ({ page }) => {
      await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', {
        ...SESSION, principal: { ...SESSION.principal, roles: [], permissions: [] },
      });
      await page.goto(localePath(locale, '/seller/listings'));
      await expect(page).toHaveURL(new RegExp(`organization_id=${BUSINESS}`));
      await expect(page.getByRole('combobox', { name: id.sellingAs })).toHaveCount(0);
    });

    test('choosing Myself is kept the same way', async ({ page }) => {
      await page.goto(localePath(locale, '/seller/dashboard'));
      await page.getByRole('combobox', { name: id.sellingAs }).click();
      await page.getByRole('option', { name: id.myself }).click();
      await expect(page.getByRole('combobox', { name: id.sellingAs })).toContainText(id.myself);
      await expect(page).not.toHaveURL(/organization_id=/);
      await page.goto(localePath(locale, '/seller/listings'));
      await expect(page.getByRole('combobox', { name: id.sellingAs })).toContainText(id.myself);
      await page.reload();
      await expect(page.getByRole('combobox', { name: id.sellingAs })).toContainText(id.myself);
      await expect(page).not.toHaveURL(/organization_id=/);
    });

    test('the editor names the business the watch is listed by', async ({ page }) => {
      await page.goto(localePath(locale, `/seller/listings/${LISTING_ID}?organization_id=${BUSINESS}`));
      await expect(page.getByText(t.listedBy.replace('{business}', BUSINESS_NAME))).toBeVisible();
      await expect(page.getByText(BUSINESS)).toHaveCount(0);
    });
  });
}
