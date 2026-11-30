import { expect, test, type Page } from '@playwright/test';

/**
 * Report this listing: the listing's own Report link opens a report already
 * about that listing. A report without a reason is held back with a plain
 * line, and a sent report says so instead of leaving the form up.
 */

const SESSION = {
  access_token: 'member-token', token_type: 'Bearer', expires_in: 900,
  account: { id: 'acct-member', email: 'member@example.test', display_name: 'Member' },
  principal: { actor: { subject_id: 'acct-member', session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-member',
};

const COPY = {
  en: { reported: 'Reported listing', open: 'Open the listing', reason: 'Reason', counterfeit: 'Suspected counterfeit', what: 'What happened', send: 'Submit report', missing: 'Choose a reason.', sent: 'Report sent', openReport: 'Open your report' },
  ar: { reported: 'الإعلان المُبلَّغ عنه', open: 'افتح الإعلان', reason: 'السبب', counterfeit: 'اشتباه بالتقليد', what: 'ماذا حدث', send: 'إرسال البلاغ', missing: 'اختر سبباً.', sent: 'تم إرسال البلاغ', openReport: 'افتح بلاغك' },
} as const;
const CASE = '5c1d8e2a-4b7f-4a93-8e6d-0f2b9a7c3e15';

async function reportListing(page: Page, locale: string) {
  const sent: unknown[] = [];
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
  await page.route(/\/trust\/v1\/moderation\/reports$/, async route => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { id: CASE } });
  });
  await page.goto(`/${locale}/operations/moderation?target_kind=listing&target_id=7a2e9c41-5b3d-4f8e-a6c0-2d9b1e4f7a35`);
  return sent;
}

for (const locale of ['en', 'ar'] as const) test(`a listing report starts from the listing and confirms when sent (${locale})`, async ({ page }) => {
  const copy = COPY[locale];
  const sent = await reportListing(page, locale);
  await expect(page.getByText(copy.reported)).toBeVisible();
  await expect(page.getByRole('link', { name: copy.open })).toHaveAttribute('href', `/${locale}/watches/7a2e9c41-5b3d-4f8e-a6c0-2d9b1e4f7a35`);
  await page.getByLabel(copy.what).fill('The photos are of a different watch.');
  await page.getByRole('button', { name: copy.send }).click();
  await expect(page.getByText(copy.missing)).toBeVisible();
  expect(sent).toHaveLength(0);
  await page.getByRole('combobox', { name: new RegExp(`^${copy.reason}`) }).click();
  await page.getByRole('option', { name: copy.counterfeit }).click();
  await page.getByRole('button', { name: copy.send }).click();
  await expect(page.getByText(copy.sent)).toBeVisible();
  expect(sent).toEqual([{ target_kind: 'listing', target_id: '7a2e9c41-5b3d-4f8e-a6c0-2d9b1e4f7a35', category: 'counterfeit', evidence: 'The photos are of a different watch.' }]);
  await expect(page.getByRole('button', { name: copy.send })).toHaveCount(0);
  await expect(page.getByRole('link', { name: copy.openReport })).toHaveAttribute('href', `/${locale}/operations/moderation?case=${CASE}`);
});
