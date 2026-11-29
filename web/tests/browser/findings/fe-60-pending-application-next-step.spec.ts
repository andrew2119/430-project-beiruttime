import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import identityAr from '../../../features/identity/ar.json';
import identityEn from '../../../features/identity/en.json';
import listingAr from '../../../features/listing-editor/ar.json';
import listingEn from '../../../features/listing-editor/en.json';

/**
 * A private seller whose application is being reviewed is told so first, with the day it was sent in
 * one shared format, on the workspace and on the verification page. The verification page no longer
 * shows a revision number or a line about the service saving it.
 */
const IDENTITY = { en: identityEn, ar: identityAr } as const;
const LISTING = { en: listingEn, ar: listingAr } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
// Sent at 00:30 on 5 November in Beirut, while it is still 4 November in UTC: the day shown is Beirut's.
const SENT = '2026-11-04T22:30:00Z';
const EMPTY = { items: [], next_cursor: null, counts: { draft: 0, publication_pending: 0, published: 0 } };

const SESSION = {
  access_token: 'sample-access', token_type: 'Bearer', expires_in: 300,
  account: { id: ACCOUNT, email: 'rami.haddad@example.com', display_name: 'Rami Haddad' },
  principal: {
    actor: { subject_id: ACCOUNT, session_id: 'sample-session', organization_id: null },
    roles: [], permissions: [], organizations: [], organization_grants: [],
  },
  access_fingerprint: 'sample-applicant',
};

const PENDING = {
  application: {
    id: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f', subject_id: ACCOUNT, revision: 3, status: 'pending',
    identity_name: 'Rami Haddad', contact: 'rami.haddad@example.com', payout_reference: 'Bank account ending 4821', reason: '',
    created_at: '2026-11-02T09:00:00Z', updated_at: SENT,
  },
};

/** The day as the pages write it, worked out by the same browser that renders them. */
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "Submitted on <date>" for the Beirut day: the exact English date, and in Arabic the day and year in Arabic digits. */
function sentOn(template: string, locale: 'en' | 'ar') {
  if (locale === 'en') return template.replace('{date}', 'November 5, 2026');
  const [before, after] = template.split('{date}');
  return new RegExp(`${esc(before)}[^0-9]*٥[^0-9]*٢٠٢٦${esc(after)}`);
}

for (const { locale, theme } of PREFERENCES) {
  test.describe(`a pending private seller application in ${locale} ${theme}`, () => {
    const id = IDENTITY[locale], t = LISTING[locale];

    test.beforeEach(async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, theme);
      await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
      await answerWith(page, '/api/web/v1/identity/v1/private-seller/applications/me', PENDING);
      await answerWith(page, '/api/web/v1/catalog/v1/seller/listings', EMPTY);
      await answerWith(page, '/api/web/v1/communications/v1/seller/workspace', {
        listings: { status: 'available', data: EMPTY }, bids: { status: 'available', data: { items: [] } },
        sales: { status: 'available', data: { items: [] } }, payout: { status: 'not_started', reason: '' },
      });
    });

    test('the workspace leads with the review and the day it was sent', async ({ page }) => {
      await page.goto(localePath(locale, '/seller/dashboard'));
      const panel = page.locator('.le-application');
      await expect(panel).toContainText(t.applicationTitle);
      await expect(panel).toContainText(sentOn(t.submittedOn, locale));
      await expect(panel.getByRole('link', { name: t.viewApplication })).toBeVisible();
    });

    test('the verification page says what happens next, in the same format', async ({ page }) => {
      await page.goto(localePath(locale, '/seller/verification'));
      await expect(page.getByText(id.reviewingApplication)).toBeVisible();
      await expect(page.getByText(sentOn(id.submittedOn, locale))).toBeVisible();
      // The internal "Revision 3" line is gone. Its Arabic word also means "review", so only the word with a number counts.
      await expect(page.locator('main')).not.toContainText(new RegExp(`${id.revision}\\s*[0-9\u0660-\u0669]`));
      await expect(page.locator('main')).not.toContainText(id.saved);
    });
  });
}
