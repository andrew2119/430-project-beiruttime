import { expect, test, type Page } from '@playwright/test';

/**
 * A refused command is a final answer: the form hands its fields back with
 * the reason and an "Edit and try again" button, instead of waiting forever on
 * a request that will never pass. Reloading the record then lets the next
 * attempt carry the record's new revision.
 */

const COPY = {
  en: { open: 'Open review', decision: 'Decision', choose: 'Choose a decision', approved: 'Approved', reason: 'Reason for this decision', save: 'Save record', retry: 'Edit and try again', stale: 'This record changed. Reload it before trying again.', required: 'Choose a decision before saving.', evidence: 'Private identity and possession evidence', identity: 'Identity evidence', possession: 'Possession evidence', reload: 'Reload current records' },
  ar: { open: 'فتح المراجعة', decision: 'القرار', choose: 'اختر قراراً', approved: 'مقبول', reason: 'سبب هذا القرار', save: 'حفظ السجل', retry: 'عدّل وحاول مرة أخرى', stale: 'تغيّر هذا السجل. أعد تحميله قبل المحاولة مجددًا.', required: 'اختر قراراً قبل الحفظ.', evidence: 'إثبات الهوية والحيازة الخاص', identity: 'إثبات الهوية', possession: 'إثبات الحيازة', reload: 'إعادة تحميل السجلات الحالية' },
} as const;

const SESSION = {
  access_token: 'review-token', token_type: 'Bearer', expires_in: 900,
  account: { id: 'acct-reviewer', email: 'reviewer@example.test', display_name: 'Reviewer' },
  principal: { actor: { subject_id: 'acct-reviewer', session_id: 'session-1', organization_id: null }, roles: ['operator'],
    permissions: ['identity.private-seller.review', 'identity.private-seller.assign'], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-reviewer',
};

const REVIEW = { id: 'review-1', application_id: 'application-1', applicant_id: 'acct-seller', reviewer_id: 'acct-reviewer', application_revision: 2, state: 'assigned', revision: 7 };
const DETAIL = { ...REVIEW, history: [], history_total: 0, history_before_revision: null };
/** The record as the reviewer's reads see it; a test moves it on to stand for another reviewer's change. */
let current = DETAIL;
const CHOICES = { assigned: [{ review_id: 'review-1', applicant_name: 'Sample Applicant Lina' }], waiting: [],
  reviews: [{ review_id: 'review-1', revision: 7, state: 'assigned', reviewer_id: 'acct-reviewer', applicant_name: 'Sample Applicant Lina', reviewer_name: 'Sample Reviewer Karim' }],
  reviewers: [{ reviewer_id: 'acct-reviewer', name: 'Sample Reviewer Karim' }, { reviewer_id: 'acct-second-reviewer', name: 'Sample Reviewer Maya' }] };
const EVIDENCE = { items: [{ id: 'file-1', kind: 'identity', size: 2048 }, { id: 'file-2', kind: 'possession', size: 4096 }] };

/** Signs a reviewer in and answers the review desk's reads; returns the commands it was sent. */
async function reviewDesk(page: Page, locale: string, answer: (path: string) => { status: number; json: unknown } = () => ({ status: 200, json: { revision: 8, state: 'approved' } })) {
  const sent: { path: string; body: unknown }[] = [];
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
  await page.route(/\/identity\/v2\/private-review-choices$/, route => route.fulfill({ json: CHOICES }));
  await page.route(/\/identity\/v2\/private-reviews\?/, route => route.fulfill({ json: { items: [REVIEW], total: 1, page: 1, page_size: 25 } }));
  await page.route(/\/identity\/v2\/private-reviews\/review-1$/, route => route.fulfill({ json: current }));
  await page.route(/\/identity\/v1\/private-reviews\/review-1\/evidence$/, route => route.fulfill({ json: EVIDENCE }));
  await page.route(/\/identity\/v1\/private-reviews\/review-1\/(?:verdict|reassign)$/, async route => {
    const path = new URL(route.request().url()).pathname;
    sent.push({ path, body: route.request().postDataJSON() });
    const { status, json } = answer(path);
    await route.fulfill({ status, json });
  });
  await page.goto(`/${locale}/operations/verification`);
  await page.getByRole('button', { name: COPY[locale as 'en' | 'ar'].open }).click();
  return sent;
}

for (const locale of ['en', 'ar'] as const) test(`a refused verdict hands the form back (${locale})`, async ({ page }) => {
  const copy = COPY[locale];
  current = DETAIL;
  let refuse = true;
  const sent = await reviewDesk(page, locale, () => refuse
    ? { status: 409, json: { error: { code: 'stale_revision', request_id: 'request-409' } } }
    : { status: 200, json: { revision: 9, state: 'approved' } });
  const form = page.locator('form', { has: page.getByRole('combobox', { name: new RegExp(`^${copy.decision}`) }) });
  await form.getByRole('combobox', { name: new RegExp(`^${copy.decision}`) }).click();
  await page.getByRole('option', { name: copy.approved }).click();
  await form.getByLabel(copy.reason).fill('Identity and possession both match.');
  await form.getByRole('button', { name: copy.save }).click();
  // The refusal is shown beside the form, not inside it.
  await expect(page.getByText(copy.stale)).toBeVisible();
  await expect(form.getByRole('button', { name: copy.retry })).toBeEnabled();
  await expect(form.getByLabel(copy.reason)).toHaveValue('Identity and possession both match.');
  await expect(form.getByLabel(copy.reason)).toBeEditable();
  expect(sent).toHaveLength(1);
  await expect(page.locator('body')).not.toContainText('request-409');
  // Another reviewer moved the record on; reloading reads it, and the next attempt carries its revision.
  current = { ...DETAIL, revision: 8 };
  refuse = false;
  await Promise.all([
    page.waitForResponse(response => /\/identity\/v2\/private-reviews\/review-1$/.test(new URL(response.url()).pathname)),
    page.getByRole('button', { name: copy.reload }).click(),
  ]);
  await expect(form.getByLabel(copy.reason)).toHaveValue('Identity and possession both match.');
  await form.getByRole('button', { name: copy.retry }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toEqual({ path: '/api/web/v1/identity/v1/private-reviews/review-1/verdict', body: { revision: 8, application_revision: 2, state: 'approved', reason: 'Identity and possession both match.' } });
});
