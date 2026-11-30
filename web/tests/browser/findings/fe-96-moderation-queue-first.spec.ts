import { expect, test, type Page } from '@playwright/test';

/**
 * A reviewer's moderation page opens on the waiting reports: the queue comes
 * first, before the decision panel, on a wide screen and on a phone, and no
 * empty report form sits in the way.
 */

const SESSION = {
  access_token: 'review-token', token_type: 'Bearer', expires_in: 900,
  account: { id: 'acct-reviewer', email: 'reviewer@example.test', display_name: 'Reviewer' },
  principal: { actor: { subject_id: 'acct-reviewer', session_id: 'session-1', organization_id: null }, roles: ['operator'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-reviewer',
};

const CASES = [{ id: 'case-1', target_kind: 'message', target_id: 'message-1', category: 'harassment', status: 'open', revision: 1, assigned_to: null, created_at: '2026-11-20T09:00:00Z', can_claim: true }];

const COPY = {
  en: { title: 'Trust & safety · Beirut Time', queue: 'Waiting reports', decision: 'Decision', report: 'Open the listing, member or message you want to report, then choose Report.' },
  ar: { title: 'الثقة والسلامة · بيروت تايم', queue: 'بلاغات منتظرة', decision: 'القرار', report: 'افتح الإعلان أو العضو أو الرسالة التي تريد الإبلاغ عنها، ثم اختر إبلاغ.' },
} as const;

async function openQueue(page: Page, locale: string) {
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
  await page.route(/\/trust\/v1\/moderation\/cases\?/, route => route.fulfill({ json: { items: CASES, next_offset: null } }));
  await page.goto(`/${locale}/operations/moderation`);
}

for (const locale of ['en', 'ar'] as const) test(`the waiting reports come first (${locale})`, async ({ page }) => {
  const copy = COPY[locale];
  await openQueue(page, locale);
  await expect(page).toHaveTitle(copy.title);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  const headings = page.locator('.ops-columns .bt-card > h2');
  await expect(headings.first()).toHaveText(copy.queue);
  const queue = await page.getByRole('heading', { level: 2, name: copy.queue }).boundingBox();
  const decision = await page.getByRole('heading', { level: 2, name: copy.decision }).boundingBox();
  // Side by side on a wide screen, stacked on a phone: either way the queue is read first.
  const narrow = (page.viewportSize()?.width ?? 1440) < 850;
  if (narrow) expect(queue!.y).toBeLessThan(decision!.y);
  else if (locale === 'ar') expect(queue!.x).toBeGreaterThan(decision!.x);
  else expect(queue!.x).toBeLessThan(decision!.x);
  await expect(page.getByText(copy.report)).toHaveCount(0);
});
