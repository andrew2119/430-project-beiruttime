import { expect, test, type Page } from '@playwright/test';

/**
 * Reassigning a review happens inside the opened review and carries its
 * current revision itself; the reviewer never types a revision number.
 */

const COPY = {
  en: { open: 'Open review', decision: 'Decision', choose: 'Choose a decision', approved: 'Approved', reason: 'Reason for this decision', save: 'Save record', retry: 'Edit and try again', stale: 'This record changed. Reload it before trying again.', required: 'Choose a decision before saving.', evidence: 'Private identity and possession evidence', identity: 'Identity evidence', possession: 'Possession evidence', reviewer: 'Assigned reviewer account reference', reassign: 'Reassign reviewer' },
  ar: { open: 'فتح المراجعة', decision: 'القرار', choose: 'اختر قراراً', approved: 'مقبول', reason: 'سبب هذا القرار', save: 'حفظ السجل', retry: 'عدّل وحاول مرة أخرى', stale: 'تغيّر هذا السجل. أعد تحميله قبل المحاولة مجددًا.', required: 'اختر قراراً قبل الحفظ.', evidence: 'إثبات الهوية والحيازة الخاص', identity: 'إثبات الهوية', possession: 'إثبات الحيازة', reviewer: 'مرجع حساب المراجع المعيّن', reassign: 'تغيير المراجع المعيّن' },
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
const EVIDENCE = { items: [{ id: 'file-1', kind: 'identity', size: 2048 }, { id: 'file-2', kind: 'possession', size: 4096 }] };

/** Signs a reviewer in and answers the review desk's reads; returns the commands it was sent. */
async function reviewDesk(page: Page, locale: string, answer: (path: string) => { status: number; json: unknown } = () => ({ status: 200, json: { revision: 8, state: 'approved' } })) {
  const sent: { path: string; body: unknown }[] = [];
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
  await page.route(/\/identity\/v2\/private-reviews\?/, route => route.fulfill({ json: { items: [REVIEW], total: 1, page: 1, page_size: 25 } }));
  await page.route(/\/identity\/v2\/private-reviews\/review-1$/, route => route.fulfill({ json: DETAIL }));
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

for (const locale of ['en', 'ar'] as const) test(`reassign sits in the opened review and fills its revision (${locale})`, async ({ page }) => {
  const copy = COPY[locale];
  const sent = await reviewDesk(page, locale, () => ({ status: 200, json: { revision: 8, state: 'assigned' } }));
  await expect(page.getByRole('heading', { name: copy.reassign })).toBeVisible();
  // The opened review's own card; a reviewer who may also assign sees the assign card beside it.
  const review = page.locator('.bt-card', { has: page.getByRole('heading', { name: REVIEW.application_id, level: 2 }) });
  const form = review.locator('form', { has: page.getByLabel(copy.reviewer) });
  await expect(form).toHaveCount(1);
  await expect(form.getByRole('spinbutton')).toHaveCount(0);
  await expect(form.locator('input[name*="revision"]')).toHaveCount(0);
  await form.getByLabel(copy.reviewer).fill('acct-second-reviewer');
  await form.getByLabel(copy.reason).fill('Moving to the Beirut desk.');
  await form.getByRole('button', { name: copy.save }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toEqual({ path: '/api/web/v1/identity/v1/private-reviews/review-1/reassign', body: { revision: 7, reviewer_id: 'acct-second-reviewer', reason: 'Moving to the Beirut desk.' } });
});
