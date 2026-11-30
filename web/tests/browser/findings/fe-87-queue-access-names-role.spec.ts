import { expect, test, type Page } from '@playwright/test';

/**
 * A queue the account cannot open names the role it needs and who grants it,
 * and offers no way into it. A whole queue page the server refuses says the
 * same, with no "try again" that could never pass.
 */

const SESSION = {
  access_token: 'desk-token', token_type: 'Bearer', expires_in: 900,
  account: { id: 'acct-operator', email: 'operator@example.test', display_name: 'Operator' },
  principal: { actor: { subject_id: 'acct-operator', session_id: 'session-1', organization_id: null }, roles: ['operator'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-operator',
};

const COPY = {
  en: { verification: 'Seller verification', role: 'Seller verification needs the reviewer role. Ask a platform administrator.', open: 'Open queue', denied: 'You do not have access to this', deniedBody: 'Your account does not have the role this needs. Ask a platform administrator.', retry: 'Try again' },
  ar: { verification: 'التحقّق من البائع', role: 'التحقق من البائعين يحتاج إلى دور المراجع. اطلب ذلك من مسؤول المنصة.', open: 'فتح القائمة', denied: 'ليس لديك صلاحية الوصول إلى هذا', deniedBody: 'لا يملك حسابك الدور المطلوب. اطلب ذلك من مسؤول المنصة.', retry: 'إعادة المحاولة' },
} as const;

async function signedIn(page: Page) {
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
}

for (const locale of ['en', 'ar'] as const) {
  test(`a refused queue on the desk names its role (${locale})`, async ({ page }) => {
    const copy = COPY[locale];
    await signedIn(page);
    await page.route(/\/communications\/v1\/operator-workspace\/queues$/, route => route.fulfill({ json: { queues: [
      { id: 'verification', route: '/operations/verification', state: 'denied', commands: false, prerequisites: [], items: [{ id: 'review-1', status: 'assigned', revision: 1 }] },
    ] } }));
    await page.goto(`/${locale}/operations/dashboard`);
    const card = page.locator('.bt-card', { has: page.getByRole('heading', { level: 2, name: copy.verification }) });
    await expect(card.getByText(copy.role)).toBeVisible();
    await expect(card.getByRole('link')).toHaveCount(0);
  });

  test(`a refused queue page names the role and offers no retry (${locale})`, async ({ page }) => {
    const copy = COPY[locale];
    await signedIn(page);
    await page.route(/\/communications\/v1\/operator-workspace\/queues\/moderation$/, route => route.fulfill({ status: 403, json: { error: { code: 'forbidden', request_id: 'request-403' } } }));
    await page.goto(`/${locale}/operations/dashboard/queues/moderation`);
    await expect(page.getByText(copy.denied)).toBeVisible();
    await expect(page.getByText(copy.deniedBody)).toBeVisible();
    await expect(page.getByRole('button', { name: copy.retry })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('request-403');
  });
}
