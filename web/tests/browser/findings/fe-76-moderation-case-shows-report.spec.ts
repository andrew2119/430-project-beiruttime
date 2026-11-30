import { expect, test, type Page } from '@playwright/test';

/**
 * An opened case shows the report itself: what was reported with a way to open
 * it, the reason, when, and what the reporter wrote, before any decision.
 */

const SESSION = {
  access_token: 'review-token', token_type: 'Bearer', expires_in: 900,
  account: { id: 'acct-reviewer', email: 'reviewer@example.test', display_name: 'Reviewer' },
  principal: { actor: { subject_id: 'acct-reviewer', session_id: 'session-1', organization_id: null }, roles: ['operator'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-reviewer',
};

const CASE = {
  id: '3f6c2a1e-8b4d-4c7a-9e2f-5a1b7c3d9e04', target_kind: 'listing', target_id: '7a2e9c41-5b3d-4f8e-a6c0-2d9b1e4f7a35', category: 'counterfeit', status: 'assigned', revision: 2, assigned_to: 'acct-reviewer',
  created_at: '2026-11-20T09:00:00Z', evidence: 'The dial printing does not match the reference and the caseback is blank.',
  can_decide: true, can_appeal: false, review_signals: [], audit_older_available: false, last_action: null, delivery: 'none', preserve_transaction_duties: true,
  audit: [{ kind: 'report', reason: 'Submitted', revision: 1, created_at: '2026-11-20T09:00:00Z' }, { kind: 'claim', reason: 'Claimed', revision: 2, created_at: '2026-11-20T09:05:00Z' }],
};

async function openCase(page: Page, locale: string) {
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
  await page.route(/\/trust\/v1\/moderation\/cases\?/, route => route.fulfill({ json: { items: [CASE], next_offset: null } }));
  await page.route(/\/trust\/v1\/moderation\/cases\/3f6c2a1e-8b4d-4c7a-9e2f-5a1b7c3d9e04(?:\?|$)/, route => route.fulfill({ json: CASE }));
  await page.goto(`/${locale}/operations/moderation?case=3f6c2a1e-8b4d-4c7a-9e2f-5a1b7c3d9e04`);
}

const COPY = {
  en: { title: 'Listing report', open: 'Open the listing', reason: 'Suspected counterfeit', wrote: 'What the reporter wrote', decision: 'Save decision' },
  ar: { title: 'بلاغ عن إعلان', open: 'افتح الإعلان', reason: 'اشتباه بالتقليد', wrote: 'ما كتبه المُبلِّغ', decision: 'احفظ القرار' },
} as const;

for (const locale of ['en', 'ar'] as const) test(`an opened case shows the report before the decision (${locale})`, async ({ page }) => {
  await openCase(page, locale);
  const copy = COPY[locale];
  const panel = page.locator('.bt-card', { has: page.getByRole('heading', { level: 2, name: copy.title }) });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('link', { name: copy.open })).toHaveAttribute('href', `/${locale}/watches/7a2e9c41-5b3d-4f8e-a6c0-2d9b1e4f7a35`);
  await expect(panel.getByText(copy.reason)).toBeVisible();
  await expect(panel.getByRole('heading', { name: copy.wrote })).toBeVisible();
  await expect(panel.getByText(CASE.evidence)).toBeVisible();
  // The report reads above the decision form.
  const report = await panel.getByText(CASE.evidence).boundingBox();
  const save = await panel.getByRole('button', { name: copy.decision }).boundingBox();
  expect(report!.y).toBeLessThan(save!.y);
  // No internal reference is shown to the reviewer.
  await expect(panel).not.toContainText('3f6c2a1e-8b4d-4c7a-9e2f-5a1b7c3d9e04');
  await expect(panel).not.toContainText('7a2e9c41-5b3d-4f8e-a6c0-2d9b1e4f7a35');
});
