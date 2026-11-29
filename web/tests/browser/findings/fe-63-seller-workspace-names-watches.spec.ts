import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/listing-editor/ar.json';
import en from '../../../features/listing-editor/en.json';

/**
 * The seller workspace names every watch: each card opens it by name ("Edit ..." or "Manage ..."), a
 * published watch says when it was published, and each running auction shows the watch and its
 * current bid (its opening price before the first bid), never the auction's reference, also for a watch
 * beyond the first page of listings. No internal wording reaches the page.
 */
const COPY = { en, ar } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const DRAFT_ID = '3b9e1d7c-2a4f-4c86-9e15-8d7f6a5b4c32';
const LIVE_ID = '6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a';
const AUCTION_ID = 'e8d7c6b5-a4f3-4e2d-9c1b-0a9f8e7d6c5b';
const FAR_ID = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b';
const FAR_AUCTION_ID = '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d';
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

function watch(id: string, brand: string, model: string, published: boolean) {
  return {
    id, revision: 3, status: published ? 'published' : 'draft', seller_type: 'private', seller_label: 'Rami Haddad',
    physical_watch_id: `${id.slice(0, 30)}aaaaaa`, is_demo: false, is_hidden: false,
    facts: {
      brand, model, reference: '', year: 2019, condition: 'Excellent', component_wear: {}, location: 'Beirut', included: [],
      no_documents: false, modified: false, modifications: [], ownership_confirmed: true, sale_mode: published ? 'auction' : 'fixed_price',
      currency: 'USD', price_minor: published ? 1150000 : 650000,
    },
    photo_ids: [], cover_id: null, published_at: published ? '2026-11-12T10:00:00Z' : null, updated_at: '2026-11-20T08:15:00Z',
    rules_version: null, fee_snapshot: null,
  };
}

const ROWS = [watch(DRAFT_ID, 'Omega', 'Speedmaster Professional Moonwatch', false), watch(LIVE_ID, 'Rolex', 'Submariner Date', true)];
const PAGE = { items: ROWS, next_cursor: null, counts: { draft: 1, publication_pending: 0, published: 1 } };

for (const { locale, theme } of PREFERENCES) {
  test(`the seller workspace names its watches in ${locale} ${theme}`, async ({ page, context, baseURL }) => {
    const t = COPY[locale];
    await chooseTheme(context, baseURL!, theme);
    await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
    await answerWith(page, '/api/web/v1/identity/v1/private-seller/applications/me', { application: null });
    await answerWith(page, '/api/web/v1/catalog/v1/seller/listings', PAGE);
    await answerWith(page, `/api/web/v1/catalog/v1/seller/listings/${FAR_ID}`, watch(FAR_ID, 'Patek Philippe', 'Nautilus 5711/1A', true));
    await answerWith(page, '/api/web/v1/communications/v1/seller/workspace', {
      listings: { status: 'available', data: PAGE },
      bids: { status: 'available', data: { items: [
        { id: AUCTION_ID, listing_id: LIVE_ID, current_minor: 1250000, currency: 'USD', accepted_sequence: 3, status: 'live' },
        { id: FAR_AUCTION_ID, listing_id: FAR_ID, current_minor: 9000000, currency: 'USD', accepted_sequence: 0, status: 'live' },
      ] } },
      sales: { status: 'available', data: { items: [] } }, payout: { status: 'not_started', reason: '' },
    });
    await page.goto(localePath(locale, '/seller/dashboard'));
    await expect(page.getByRole('link', { name: t.editWatch.replace('{watch}', 'Omega Speedmaster Professional Moonwatch') })).toBeVisible();
    await expect(page.getByRole('link', { name: t.manageWatch.replace('{watch}', 'Rolex Submariner Date') })).toBeVisible();
    const [before, after] = t.publishedOn.split('{date}');
    await expect(page.locator('.le-watch-row').filter({ hasText: 'Rolex Submariner Date' })).toContainText(new RegExp(`${esc(before)}.+${esc(after)}`));
    const bid = page.locator('.le-activity-list li').first();
    await expect(bid).toContainText('Rolex Submariner Date');
    await expect(bid).toContainText(t.currentBid);
    const count = (n: number) => t.acceptedBids.replace('{count}', new Intl.NumberFormat(locale === 'ar' ? 'ar-LB' : 'en-US').format(n));
    await expect(bid).toContainText(count(3));
    const opening = page.locator('.le-activity-list li').nth(1);
    await expect(opening).toContainText('Patek Philippe Nautilus 5711/1A');
    await expect(opening).toContainText(t.openingPrice);
    await expect(opening).not.toContainText(t.currentBid);
    await expect(opening).not.toContainText(t.acceptedBids.split('{count}')[0]!.trim());
    await expect(page.locator('main')).not.toContainText(AUCTION_ID);
    await expect(page.locator('main')).not.toContainText(FAR_AUCTION_ID);
    await expect(page.locator('main')).not.toContainText(/real catalog|fence/i);
  });
}
