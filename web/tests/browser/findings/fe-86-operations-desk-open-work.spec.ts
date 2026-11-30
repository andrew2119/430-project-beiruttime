import { expect, test, type Page } from '@playwright/test';

/**
 * The operations desk shows only the work still open in each queue, each item
 * leading to its queue; a queue with nothing open says so in words.
 */

const SESSION = {
  access_token: 'desk-token', token_type: 'Bearer', expires_in: 900,
  account: { id: 'acct-operator', email: 'operator@example.test', display_name: 'Operator' },
  principal: { actor: { subject_id: 'acct-operator', session_id: 'session-1', organization_id: null }, roles: ['operator'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-operator',
};

const QUEUES = [
  { id: 'moderation', route: '/operations/moderation', state: 'ready', commands: true, prerequisites: [], items: [
    { id: 'case-1', status: 'open', revision: 1 }, { id: 'case-2', status: 'assigned', revision: 2 }, { id: 'case-3', status: 'decided', revision: 4 },
  ] },
  { id: 'verification', route: '/operations/verification', state: 'ready', commands: true, prerequisites: [], items: [{ id: 'review-1', status: 'approved', revision: 3 }] },
];

const COPY = {
  en: { title: 'Operations desk · Beirut Time', moderation: 'Trust & safety', verification: 'Seller verification', none: 'No open work', noneBody: 'Nothing is waiting here right now.' },
  ar: { title: 'مكتب العمليات · بيروت تايم', moderation: 'الثقة والسلامة', verification: 'التحقّق من البائع', none: 'لا يوجد عمل مفتوح', noneBody: 'لا شيء ينتظر هنا الآن.' },
} as const;

async function openDesk(page: Page, locale: string) {
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
  await page.route(/\/communications\/v1\/operator-workspace\/queues$/, route => route.fulfill({ json: { queues: QUEUES } }));
  await page.goto(`/${locale}/operations/dashboard`);
}

for (const locale of ['en', 'ar'] as const) for (const theme of ['light', 'dark'] as const)
  test(`the desk lists open work only (${locale}, ${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'bt-theme', value: theme, url: baseURL!, sameSite: 'Lax' }]);
    await openDesk(page, locale);
    const copy = COPY[locale];
    await expect(page).toHaveTitle(copy.title);
    // Staff pages stay out of search results.
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    const moderation = page.locator('.bt-card', { has: page.getByRole('heading', { level: 2, name: copy.moderation }) });
    await expect(moderation.locator('.ops-records > li')).toHaveCount(2);
    for (const link of await moderation.locator('.ops-records a').all()) await expect(link).toHaveAttribute('href', `/${locale}/operations/moderation`);
    const verification = page.locator('.bt-card', { has: page.getByRole('heading', { level: 2, name: copy.verification }) });
    await expect(verification.getByText(copy.none)).toBeVisible();
    await expect(verification.getByText(copy.noneBody)).toBeVisible();
    await expect(verification.locator('.ops-records')).toHaveCount(0);
  });

const PAGES = {
  en: { verification: 'Verification review · Beirut Time', queue: 'Trust & safety queue · Beirut Time' },
  ar: { verification: 'مراجعة التحقق · بيروت تايم', queue: 'قائمة الثقة والسلامة · بيروت تايم' },
} as const;

for (const locale of ['en', 'ar'] as const) test(`each operations page names itself and stays out of search (${locale})`, async ({ page }) => {
  await page.route('**/api/web/v1/identity/v1/accounts/refresh', route => route.fulfill({ json: SESSION }));
  for (const [path, title] of [['/operations/verification', PAGES[locale].verification], ['/operations/dashboard/queues/moderation', PAGES[locale].queue]] as const) {
    await page.goto(`/${locale}${path}`);
    await expect(page).toHaveTitle(title);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  }
});
