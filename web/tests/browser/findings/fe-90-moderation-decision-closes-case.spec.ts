import { expect, test, type Page } from '@playwright/test';

/**
 * Deciding a case closes it: the reviewer sends a decision from an open case,
 * the case is read again, and it then shows its outcome and what happened to
 * the content, names the history entry by its action, and no longer offers a
 * decision form that could be sent twice.
 */

const SESSION = {
  access_token: 'review-token', token_type: 'Bearer', expires_in: 900,
  account: { id: 'acct-reviewer', email: 'reviewer@example.test', display_name: 'Reviewer' },
  principal: { actor: { subject_id: 'acct-reviewer', session_id: 'session-1', organization_id: null }, roles: ['operator'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-reviewer',
};

const CASE_ID = '3f6c2a1e-8b4d-4c7a-9e2f-5a1b7c3d9e04';
const WATCH_ID = '7a2e9c41-5b3d-4f8e-a6c0-2d9b1e4f7a35';

const OPEN = {
  id: CASE_ID, target_kind: 'listing', target_id: WATCH_ID, category: 'counterfeit', status: 'assigned', revision: 2, assigned_to: 'acct-reviewer',
  created_at: '2026-11-20T09:00:00Z', evidence: 'The caseback is blank.', can_decide: true, can_appeal: false, review_signals: [], audit_older_available: false,
  last_action: null, delivery: 'none', preserve_transaction_duties: true,
  audit: [{ kind: 'claim', reason: null, revision: 2, created_at: '2026-11-20T10:00:00Z' }],
};

const DECIDED = {
  ...OPEN, status: 'decided', revision: 3, last_action: 'hide', delivery: 'acknowledged',
  audit: [{ kind: 'hide', reason: 'Confirmed counterfeit dial.', revision: 3, created_at: '2026-11-21T08:00:00Z' }, ...OPEN.audit],
};

const COPY = {
  en: { outcome: 'Outcome', decision: 'Decision', action: 'Hide content', reason: 'Reason for the decision', delivered: 'The listing has been updated.', save: 'Save decision' },
  ar: { outcome: 'النتيجة', decision: 'القرار', action: 'إخفاء المحتوى', reason: 'سبب القرار', delivered: 'تم تحديث الإعلان.', save: 'احفظ القرار' },
} as const;

/** Opens an undecided case; the case reads as decided once a decision has been sent. Returns the decisions sent. */
async function openCase(page: Page, locale: string) {
  const sent: unknown[] = [];
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
  await page.route(/\/trust\/v1\/moderation\/cases\?/, route => route.fulfill({ json: { items: [sent.length ? DECIDED : OPEN], next_offset: null } }));
  await page.route(new RegExp(`/trust/v1/moderation/cases/${CASE_ID}/decisions$`), async route => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ json: { id: CASE_ID, status: 'decided', revision: 3 } });
  });
  await page.route(new RegExp(`/trust/v1/moderation/cases/${CASE_ID}(?:\\?|$)`), route => route.fulfill({ json: sent.length ? DECIDED : OPEN }));
  await page.goto(`/${locale}/operations/moderation?case=${CASE_ID}`);
  return sent;
}

for (const locale of ['en', 'ar'] as const) test(`a decision closes the case and shows its outcome (${locale})`, async ({ page }) => {
  const copy = COPY[locale];
  const sent = await openCase(page, locale);
  await page.getByRole('combobox', { name: new RegExp(`^${copy.decision}`) }).click();
  await page.getByRole('option', { name: copy.action }).click();
  await page.getByLabel(copy.reason).fill('Confirmed counterfeit dial.');
  await page.getByRole('button', { name: copy.save }).click();
  await expect.poll(() => sent).toEqual([{ action: 'hide', reason: 'Confirmed counterfeit dial.' }]);
  const outcome = page.locator('.ops-private', { has: page.getByRole('heading', { name: copy.outcome }) });
  await expect(outcome.getByText(copy.action)).toBeVisible();
  await expect(outcome.getByRole('status')).toHaveText(copy.delivered);
  await expect(page.locator('.ops-audit li').first().locator('strong')).toHaveText(copy.action);
  await expect(page.getByRole('button', { name: copy.save })).toHaveCount(0);
});
