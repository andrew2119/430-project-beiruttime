import { expect, test, type Page } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/listing-editor/ar.json';
import en from '../../../features/listing-editor/en.json';

/**
 * Publishing a personal listing that still needs its possession proof. The answer sits next to the
 * Publish button and is brought into view; it points to the proof for this listing and never offers
 * Try again, because trying again cannot change the answer. Any other refusal says what it is: a missing
 * permission reads as one, and a hidden listing says it is hidden; neither points at the proof.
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

const QUOTE = {
  price_minor: 650000, currency: 'USD', id: '5e4d3c2b-1a09-4f8e-9d7c-6b5a4f3e2d1c', owner_id: ACCOUNT, subject_id: LISTING_ID,
  subject_revision: 4, schedule_id: 'usd-v2', purpose: 'purchase', source: 'sample', sample: true,
  seller_commission_minor: 32500, buyer_fee_minor: 19500, expires_at: '2030-01-01T00:00:00Z',
};

function listing(status: 'draft' | 'publication_pending') {
  return {
    id: LISTING_ID, revision: 4, status, seller_type: 'private', seller_label: 'Rami Haddad',
    physical_watch_id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', is_demo: false, is_hidden: false,
    facts: {
      brand: 'Omega', model: 'Speedmaster Professional Moonwatch', reference: '310.30.42.50.01.001', year: 2021,
      condition: 'Excellent, light marks on the clasp', component_wear: {}, location: 'Beirut', included: ['box', 'papers'],
      no_documents: false, modified: false, modifications: [], ownership_confirmed: true, sale_mode: 'fixed_price', currency: 'USD', price_minor: 650000,
    },
    photo_ids: [], cover_id: null, published_at: null, updated_at: '2026-11-20T08:15:00Z', rules_version: null, fee_snapshot: QUOTE,
  };
}

async function openReview(page: Page, locale: keyof typeof COPY) {
  await page.goto(localePath(locale, `/seller/listings/${LISTING_ID}`));
  await page.getByRole('tab', { name: COPY[locale].review }).click();
  await page.getByRole('button', { name: COPY[locale].publish }).click();
}

for (const { locale, theme } of PREFERENCES) {
  test.describe(`publishing a personal listing in ${locale} ${theme}`, () => {
    const t = COPY[locale];

    test.beforeEach(async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, theme);
      await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
      await answerWith(page, `${LISTINGS}/${LISTING_ID}`, listing('draft'));
      await answerWith(page, `${LISTINGS}/${LISTING_ID}/media`, { items: [] });
    });

    test('a missing permission reads as one, next to the button, without pointing at the proof', async ({ page }) => {
      await answerWith(page, `${LISTINGS}/${LISTING_ID}/publish`, { error: { code: 'forbidden', request_id: '' } }, 403);
      await openReview(page, locale);
      const place = page.locator('.le-publish');
      const answer = place.getByRole('alert');
      await expect(answer).toContainText(t.forbidden);
      await expect(answer).toBeInViewport();
      await expect(place.getByRole('link', { name: t.startPossessionProof })).toHaveCount(0);
    });

    test('a hidden listing says it is hidden rather than refused', async ({ page }) => {
      await answerWith(page, `${LISTINGS}/${LISTING_ID}/publish`, { error: { code: 'listing_moderated', request_id: '' } }, 403);
      await openReview(page, locale);
      const answer = page.locator('.le-publish').getByRole('alert');
      await expect(answer).toContainText(t.publishModerated);
      await expect(answer).not.toContainText(t.forbidden);
    });

    test('a review waiting on the seller says so and offers the proof', async ({ page }) => {
      await answerWith(page, `${LISTINGS}/${LISTING_ID}/publish`, {
        error: { code: 'publication_review_pending', request_id: '', details: { pending_reason: 'possession_proof_required', next_actor: 'seller', subject_id: LISTING_ID } },
      }, 409);
      await openReview(page, locale);
      const place = page.locator('.le-publish');
      await expect(place.getByRole('status').filter({ hasText: t.waitingTitle }).first()).toBeVisible();
      await expect(place.getByRole('link', { name: t.startPossessionProof })).toHaveAttribute('href', new RegExp(`listing=${LISTING_ID}`));
      await expect(place.getByRole('button', { name: t.retry })).toHaveCount(0);
      await expect(place.getByRole('button', { name: t.checkAgain })).toHaveCount(0);
    });

    test('a listing waiting for review is badged in My listings', async ({ page }) => {
      await answerWith(page, LISTINGS, { items: [listing('publication_pending')], next_cursor: null, counts: { draft: 0, publication_pending: 1, published: 0 } });
      await page.goto(localePath(locale, '/seller/listings'));
      await expect(page.getByText(t.publication_pending, { exact: true }).first()).toBeVisible();
    });
  });
}
