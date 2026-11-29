import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/listing-editor/ar.json';
import en from '../../../features/listing-editor/en.json';

/**
 * A new listing does not pick a sale method for the seller. Each method says in one line what it means
 * for the buyer, and saving without a choice asks for one and moves focus to the first method.
 */
const COPY = { en, ar } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const MODES = [['fixed_price', 'fixedPriceHint'], ['auction', 'auctionHint'], ['offer', 'offerHint']] as const;

const SESSION = {
  access_token: 'sample-access', token_type: 'Bearer', expires_in: 300,
  account: { id: ACCOUNT, email: 'rami.haddad@example.com', display_name: 'Rami Haddad' },
  principal: {
    actor: { subject_id: ACCOUNT, session_id: 'sample-session', organization_id: null },
    roles: ['private_seller'], permissions: ['identity.listings.publish'], organizations: [], organization_grants: [],
  },
  access_fingerprint: 'sample-personal',
};

for (const { locale, theme } of PREFERENCES) {
  test(`the sale method is the seller's own choice in ${locale} ${theme}`, async ({ page, context, baseURL }) => {
    const t = COPY[locale];
    let sent = 0;
    await chooseTheme(context, baseURL!, theme);
    await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
    await page.route((url) => url.pathname.startsWith('/api/web/v1/catalog/v1/seller/listings'), (route) => {
      if (route.request().method() !== 'GET') sent += 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], next_cursor: null, counts: { draft: 0, publication_pending: 0, published: 0 } }) });
    });
    await page.goto(localePath(locale, '/seller/listings?draft=new'));
    for (const [mode, hint] of MODES) {
      await expect(page.locator(`#sale-mode-${mode}`)).not.toBeChecked();
      await expect(page.getByText(t[hint])).toBeVisible();
    }
    await page.getByLabel(t.brand).fill('Omega');
    await page.locator('.hx-act-primary').click();
    await expect(page.locator('#sale-mode-error')).toHaveText(t.saleModeRequired);
    await expect(page.locator('#sale-mode-fixed_price')).toBeFocused();
    expect(sent).toBe(0);
  });
}
