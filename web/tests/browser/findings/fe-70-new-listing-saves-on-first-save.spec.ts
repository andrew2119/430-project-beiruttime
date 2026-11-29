import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/listing-editor/ar.json';
import en from '../../../features/listing-editor/en.json';

/**
 * Create a listing opens a blank editor and creates nothing. The draft is made on the first Save draft,
 * exactly once, and the editor then moves to the saved draft's own address.
 */
const COPY = { en, ar } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const LISTING_ID = '3b9e1d7c-2a4f-4c86-9e15-8d7f6a5b4c32';
const LISTINGS = '/api/web/v1/catalog/v1/seller/listings';

const SESSION = {
  access_token: 'sample-access', token_type: 'Bearer', expires_in: 300,
  account: { id: ACCOUNT, email: 'rami.haddad@example.com', display_name: 'Rami Haddad' },
  principal: {
    actor: { subject_id: ACCOUNT, session_id: 'sample-session', organization_id: null },
    roles: ['private_seller'], permissions: ['identity.listings.publish'], organizations: [], organization_grants: [],
  },
  access_fingerprint: 'sample-personal',
};

function draft(revision: number, brand: string) {
  return {
    id: LISTING_ID, revision, status: 'draft', seller_type: 'private', seller_label: 'Rami Haddad',
    physical_watch_id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', is_demo: false, is_hidden: false,
    facts: {
      brand, model: '', reference: '', year: null, condition: '', component_wear: {}, location: '', included: [],
      no_documents: false, modified: null, modifications: [], ownership_confirmed: false, sale_mode: 'fixed_price', currency: 'USD', price_minor: null,
    },
    photo_ids: [], cover_id: null, published_at: null, updated_at: '2026-11-29T09:00:00Z', rules_version: null, fee_snapshot: null,
  };
}

for (const { locale, theme } of PREFERENCES) {
  test(`a new listing is created on its first save, once, in ${locale} ${theme}`, async ({ page, context, baseURL }) => {
    const t = COPY[locale];
    let creates = 0, puts = 0;
    let sent: { facts?: { brand?: string; sale_mode?: string } } = {};
    await chooseTheme(context, baseURL!, theme);
    await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
    await page.route((url) => url.pathname === LISTINGS, (route) => {
      if (route.request().method() === 'POST') { creates += 1; sent = route.request().postDataJSON(); }
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify(route.request().method() === 'POST' ? draft(1, 'Omega') : { items: [], next_cursor: null, counts: { draft: 0, publication_pending: 0, published: 0 } }),
      });
    });
    await page.route((url) => url.pathname === `${LISTINGS}/${LISTING_ID}`, (route) => {
      if (route.request().method() === 'PUT') puts += 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(draft(1, 'Omega')) });
    });
    await answerWith(page, `${LISTINGS}/${LISTING_ID}/media`, { items: [] });
    await page.goto(localePath(locale, '/seller/listings'));
    await page.getByRole('button', { name: t.newListing }).first().click();
    await expect(page).toHaveURL(/draft=new/);
    await expect(page.getByRole('status').filter({ hasText: t.notSaved })).toBeVisible();
    expect(creates).toBe(0);
    await page.getByLabel(t.brand).fill('Omega');
    await page.locator('#sale-mode-fixed_price').check();
    await page.locator('.hx-act-primary').click();
    await expect(page).toHaveURL(new RegExp(`/seller/listings/${LISTING_ID}`));
    await expect(page.getByRole('status').filter({ hasText: t.notSaved })).toHaveCount(0);
    expect(creates).toBe(1);
    expect(sent.facts?.brand).toBe('Omega');
    expect(sent.facts?.sale_mode).toBe('fixed_price');
    expect(puts).toBe(0);
  });
}
