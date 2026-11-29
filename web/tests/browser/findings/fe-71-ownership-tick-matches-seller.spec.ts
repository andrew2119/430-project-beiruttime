import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/listing-editor/ar.json';
import en from '../../../features/listing-editor/en.json';

/**
 * The ownership tick says what the seller is promising: a person selling as themselves owns and holds
 * the watch; someone selling for a business is authorized to sell it for that business, by name.
 * The publication terms follow the same choice.
 */
const COPY = { en, ar } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const BUSINESS = '7c2e9a4b-1d3f-4b6a-8e5c-2f9d0a1b3c4e';
const BUSINESS_NAME = 'Maison Haddad Watches';
const EMPTY = { items: [], next_cursor: null, counts: { draft: 0, publication_pending: 0, published: 0 } };

function session(business: boolean) {
  return {
    access_token: 'sample-access', token_type: 'Bearer', expires_in: 300,
    account: { id: ACCOUNT, email: 'rami.haddad@example.com', display_name: 'Rami Haddad' },
    principal: {
      actor: { subject_id: ACCOUNT, session_id: 'sample-session', organization_id: null },
      roles: ['private_seller'], permissions: ['identity.listings.publish'], organizations: business ? [BUSINESS] : [],
      organization_grants: business ? [{ organization_id: BUSINESS, roles: ['business_seller'], permissions: ['business.stock.write', 'identity.listings.publish'] }] : [],
    },
    access_fingerprint: business ? 'sample-business-member' : 'sample-personal',
  };
}

for (const { locale, theme } of PREFERENCES) {
  test.describe(`the ownership tick in ${locale} ${theme}`, () => {
    const t = COPY[locale];

    test.beforeEach(async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, theme);
      await answerWith(page, '/api/web/v1/catalog/v1/seller/listings', EMPTY);
      await answerWith(page, `/api/web/v1/service-operations/v1/directory/businesses/${BUSINESS}`, { display_name: BUSINESS_NAME });
    });

    test('selling as myself promises I own and hold the watch', async ({ page }) => {
      await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', session(false));
      await page.goto(localePath(locale, '/seller/listings?draft=new'));
      await expect(page.getByRole('checkbox', { name: t.ownershipPrivate })).toBeVisible();
      await page.getByRole('tab', { name: t.review }).click();
      await expect(page.getByText(t.privateAssuranceTerms)).toBeVisible();
    });

    test('selling for a business promises authority to sell for it', async ({ page }) => {
      await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', session(true));
      await page.goto(localePath(locale, `/seller/listings?draft=new&organization_id=${BUSINESS}`));
      await expect(page.getByRole('checkbox', { name: t.ownershipBusiness.replace('{business}', BUSINESS_NAME) })).toBeVisible();
      await expect(page.getByRole('checkbox', { name: t.ownershipPrivate })).toHaveCount(0);
      await page.getByRole('tab', { name: t.review }).click();
      await expect(page.getByText(t.businessAssuranceTerms)).toBeVisible();
    });
  });
}
