import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/listing-editor/ar.json';
import en from '../../../features/listing-editor/en.json';

/**
 * The listing editor speaks plainly: a blank draft says it is not saved yet and shows no empty side
 * panel; a saved draft says when; the photo step says what it accepts and names the cover photo;
 * Save draft is the main action; no revision numbers or fee schedule names reach the page.
 */
const COPY = { en, ar } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const LISTING_ID = '3b9e1d7c-2a4f-4c86-9e15-8d7f6a5b4c32';
const PHOTO_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const LISTINGS = '/api/web/v1/catalog/v1/seller/listings';
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SESSION = {
  access_token: 'sample-access', token_type: 'Bearer', expires_in: 300,
  account: { id: ACCOUNT, email: 'rami.haddad@example.com', display_name: 'Rami Haddad' },
  principal: {
    actor: { subject_id: ACCOUNT, session_id: 'sample-session', organization_id: null },
    roles: ['private_seller'], permissions: ['identity.listings.publish'], organizations: [], organization_grants: [],
  },
  access_fingerprint: 'sample-personal',
};

const SAVED = {
  id: LISTING_ID, revision: 7, status: 'draft', seller_type: 'private', seller_label: 'Rami Haddad',
  physical_watch_id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', is_demo: false, is_hidden: false,
  facts: {
    brand: 'Omega', model: 'Speedmaster Professional Moonwatch', reference: '310.30.42.50.01.001', year: 2021, condition: 'Excellent',
    component_wear: {}, location: 'Beirut', included: [], no_documents: false, modified: false, modifications: [],
    ownership_confirmed: true, sale_mode: 'fixed_price', currency: 'USD', price_minor: 650000,
  },
  photo_ids: [PHOTO_ID], cover_id: PHOTO_ID, published_at: null, updated_at: '2026-11-20T08:15:00Z', rules_version: 'usd-v2',
  fee_snapshot: null,
};

for (const { locale, theme } of PREFERENCES) {
  test.describe(`the listing editor in ${locale} ${theme}`, () => {
    const t = COPY[locale];

    test.beforeEach(async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, theme);
      await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
      await answerWith(page, LISTINGS, { items: [], next_cursor: null, counts: { draft: 0, publication_pending: 0, published: 0 } });
      await answerWith(page, `${LISTINGS}/${LISTING_ID}`, SAVED);
      await answerWith(page, `${LISTINGS}/${LISTING_ID}/media`, { items: [] });
    });

    test('a blank draft says it is not saved and has no empty side panel', async ({ page }) => {
      await page.goto(localePath(locale, '/seller/listings?draft=new'));
      await expect(page.getByRole('status').filter({ hasText: t.notSaved })).toBeVisible();
      await expect(page.locator('.le-editor-aside')).toHaveCount(0);
      await expect(page.locator('.hx-act-primary')).toHaveAccessibleName(t.save);
      await page.getByRole('tab', { name: t.photos }).click();
      await expect(page.getByText(t.photoHint)).toBeVisible();
    });

    test('a saved draft says when, names its cover and hides service details', async ({ page }) => {
      await page.goto(localePath(locale, `/seller/listings/${LISTING_ID}`));
      const [before] = t.savedAt.split('{time}');
      await expect(page.getByRole('status').filter({ hasText: new RegExp(esc(before.trim())) })).toBeVisible();
      await expect(page.locator('.hx-act-primary')).toHaveAccessibleName(t.save);
      await page.getByRole('tab', { name: t.photos }).click();
      await expect(page.getByText(t.photoHint)).toBeVisible();
      await expect(page.getByRole('button', { name: t.cover, exact: true })).toBeVisible();
      await expect(page.locator('main')).not.toContainText(/usd-v2/);
      await expect(page.locator('main')).not.toContainText(t.revision);
    });
  });
}
