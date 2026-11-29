import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/listing-editor/ar.json';
import en from '../../../features/listing-editor/en.json';

/** The payout card says plainly when a seller is paid, and never shows the service's own status words. */
const COPY = { en, ar } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const EMPTY = { items: [], next_cursor: null, counts: { draft: 0, publication_pending: 0, published: 0 } };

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
  test(`the payout card explains when payment comes in ${locale} ${theme}`, async ({ page, context, baseURL }) => {
    const t = COPY[locale];
    await chooseTheme(context, baseURL!, theme);
    await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
    await answerWith(page, '/api/web/v1/identity/v1/private-seller/applications/me', { application: null });
    await answerWith(page, '/api/web/v1/catalog/v1/seller/listings', EMPTY);
    await answerWith(page, '/api/web/v1/communications/v1/seller/workspace', {
      listings: { status: 'available', data: EMPTY }, bids: { status: 'available', data: { items: [] } },
      sales: { status: 'available', data: { items: [] } }, payout: { status: 'held_for_dispute_window', reason: 'settlement_pending' },
    });
    await page.goto(localePath(locale, '/seller/dashboard'));
    const card = page.locator('.le-panel').filter({ has: page.getByRole('heading', { name: t.payout }) });
    await expect(card).toContainText(t.payoutHint);
    await expect(card).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/held_for_dispute_window|settlement_pending/);
  });
}
