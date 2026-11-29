import { expect, test, type Page } from '@playwright/test';

/**
 * The review desk lists the reports waiting for a reviewer, each with its kind,
 * reason and state, and offers to take the ones nobody holds yet.
 */

const SESSION = {
  access_token: 'review-token', token_type: 'Bearer', expires_in: 900,
  account: { id: 'acct-reviewer', email: 'reviewer@example.test', display_name: 'Reviewer' },
  principal: { actor: { subject_id: 'acct-reviewer', session_id: 'session-1', organization_id: null }, roles: ['operator'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-reviewer',
};

const CASES = [
  { id: 'case-1', target_kind: 'listing', target_id: 'watch-1', category: 'counterfeit', status: 'open', revision: 1, assigned_to: null, created_at: '2026-11-20T09:00:00Z', can_claim: true },
  { id: 'case-2', target_kind: 'user', target_id: 'member-1', category: 'harassment', status: 'assigned', revision: 3, assigned_to: 'acct-reviewer', created_at: '2026-11-21T10:30:00Z', can_release: true },
];

async function signedInReviewer(page: Page) {
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
  await page.route(/\/trust\/v1\/moderation\/cases\?/, route => route.fulfill({ json: { items: CASES, next_offset: null } }));
}

const COPY = {
  en: { queue: 'Waiting reports', listing: 'Listing report · Suspected counterfeit', claim: 'Assign to me' },
  ar: { queue: 'بلاغات منتظرة', listing: 'بلاغ عن إعلان · اشتباه بالتقليد', claim: 'أسنده إليّ' },
} as const;

for (const locale of ['en', 'ar'] as const) test(`the review desk lists every waiting report (${locale})`, async ({ page }) => {
  await signedInReviewer(page);
  await page.goto(`/${locale}/operations/moderation`);
  const queue = page.locator('.bt-card', { has: page.getByRole('heading', { name: COPY[locale].queue }) });
  await expect(queue).toBeVisible();
  await expect(queue.locator('.ops-records > li')).toHaveCount(2);
  await expect(queue.getByText(COPY[locale].listing)).toBeVisible();
  // The unheld report offers to take it; the held one opens instead.
  await expect(queue.getByRole('button', { name: COPY[locale].claim })).toHaveCount(1);
  await expect(queue.locator('.ops-records > li').nth(1).getByRole('link')).toBeVisible();
  // Every row says when it was reported, once, in Beirut time and in words, never as a raw stamp.
  const rows = queue.locator('.ops-records > li');
  for (const [index, item] of CASES.entries()) {
    const time = rows.nth(index).locator('time');
    await expect(time).toHaveCount(1);
    await expect(time).toHaveAttribute('dateTime', item.created_at);
    const expected = await page.evaluate(([value, language]) => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Beirut' }).format(new Date(value)), [item.created_at, locale] as const);
    await expect(time).toHaveText(expected);
  }
  // Worked case: 09:00 and 10:30 UTC on these November days are 11:00 and 12:30 in Beirut.
  if (locale === 'en') {
    await expect(rows.nth(0).locator('time')).toContainText('11:00');
    await expect(rows.nth(1).locator('time')).toContainText('12:30');
  }
});
