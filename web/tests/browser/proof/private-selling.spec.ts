import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import en from '../../../features/identity/en.json';
import ar from '../../../features/identity/ar.json';

/*
 * A private seller sends their identity for independent review, sees a requested correction with its
 * notes and sends the application again, and once approved supplies a fresh possession proof for each
 * watch they list. Each state is pictured at 1440 and 390 wide, in English and Arabic.
 */

const API = '/api/web/v1';
const REFRESH = `${API}/identity/v1/accounts/refresh`;
const APPLICATION = `${API}/identity/v1/private-seller/applications/me`;
const SEND = `${API}/identity/v1/private-seller/applications`;
const LISTING = '3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b';
const SUBJECT = '00000009-2a4d-4e6f-8a9b-000000000001';
const SIZES = [
  { name: '1440', options: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  { name: '390', options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
] as const;

const seller = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: SUBJECT, email: 'seller@example.test', display_name: 'Test Seller' },
  principal: { actor: { subject_id: SUBJECT, session_id: 'session-9', organization_id: null }, roles: ['buyer', 'private_seller'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-9',
};
const application = (status: string, revision: number, reason: string) => ({
  id: 'PS-2026-0412', subject_id: SUBJECT, revision, status, identity_name: 'Test Seller', contact: 'seller@example.test',
  payout_reference: 'DEMO-RECIPIENT', reason, created_at: '2026-11-20T09:00:00Z', updated_at: '2026-11-28T15:30:00Z',
});
const step = {
  listing_id: LISTING, watch_id: '4f5a6b7c-8d9e-4fa0-8b1c-2d3e4f5a6b7c', listing_revision: 1, state: 'issued', revision: 1,
  assignment_revision: 0, expires_at: '2026-11-30T18:00:00Z', submitted_at: null, reason: null, pending_reason: null,
  next_actor: 'seller', next_review_at: null, can_issue: false, can_submit: true,
};

type Case = { name: string; path: string; answer: unknown; heading: { en: string; ar: string }; code?: boolean };
const CASES: Case[] = [
  { name: 'sent', path: '/seller/verification', answer: application('pending', 1, ''), heading: { en: en.pending, ar: ar.pending } },
  {
    name: 'correction', path: '/seller/verification',
    answer: application('correction', 2, 'The name on the identity proof does not match the name entered. Send a proof that shows the full name.'),
    heading: { en: en.correction, ar: ar.correction },
  },
  { name: 'approved-proof', path: `/seller/verification?listing=${LISTING}`, answer: application('approved', 3, ''), heading: { en: en.listingProof, ar: ar.listingProof }, code: true },
];

/** Signs the seller in and answers their application and the linked listing's proof; anything else is missing. */
async function serve(page: Page, item: Case) {
  await page.route('**/api/**', async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() === 'POST' && path === REFRESH) return reply(seller);
    if (request.method() === 'POST' && path === SEND) return reply({ application: application('pending', 3, '') });
    if (path === APPLICATION) return reply({ application: item.answer });
    if (path === `${API}/identity/v1/listing-reviews/${LISTING}`) return reply(step);
    return reply({ error: { code: 'unavailable', request_id: 'private-selling' } }, 404);
  });
}

async function picture(browser: Browser, baseURL: string, info: TestInfo, item: Case, locale: 'en' | 'ar', size: (typeof SIZES)[number]) {
  const copy = locale === 'ar' ? ar : en;
  const context = await browser.newContext({ ...size.options, baseURL, colorScheme: 'light', locale: locale === 'ar' ? 'ar-LB' : 'en-US' });
  await context.addCookies([
    { name: 'bt-theme', value: 'light', url: baseURL, sameSite: 'Lax' },
    { name: 'bt-locale', value: locale, url: baseURL, sameSite: 'Lax' },
  ]);
  if (item.code) {
    await context.addInitScript(([key, value]) => sessionStorage.setItem(key, value), [
      `beirut-time.possession-code:${LISTING}`, JSON.stringify({ challenge_id: 'challenge-1', code: '4821-7730', revision: 1 }),
    ] as const);
  }
  const page = await context.newPage();
  try {
    await serve(page, item);
    await page.goto(`/${locale}${item.path}`);
    await expect(page.getByRole('heading', { name: copy.applicationTitle })).toBeVisible();
    await expect(page.getByText(item.heading[locale], { exact: true }).first()).toBeVisible();
    if (item.name === 'correction') await expect(page.getByRole('button', { name: copy.sendApplication })).toBeVisible();
    if (item.code) await expect(page.getByText('4821-7730', { exact: true })).toBeVisible();
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side').toBe(true);
    await page.waitForTimeout(1_000);
    const top = info.outputPath(`seller-${item.name}-${locale}-${size.name}.png`);
    await page.screenshot({ path: top, animations: 'disabled' });
    await info.attach(`seller-${item.name}-${locale}-${size.name}`, { path: top, contentType: 'image/png' });
    const focus = item.code ? page.getByText('4821-7730', { exact: true }) : page.getByText(item.heading[locale], { exact: true }).first();
    await focus.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    const lower = info.outputPath(`seller-${item.name}-${locale}-${size.name}-detail.png`);
    await page.screenshot({ path: lower, animations: 'disabled' });
    await info.attach(`seller-${item.name}-${locale}-${size.name}-detail`, { path: lower, contentType: 'image/png' });
  } finally {
    await context.close();
  }
}

for (const item of CASES) {
  test(`private selling shows its review state: ${item.name}`, async ({ browser, baseURL }, info) => {
    for (const size of SIZES) for (const locale of ['en', 'ar'] as const) await picture(browser, baseURL!, info, item, locale, size);
  });
}

test('after sending again, focus lands on the new review state', async ({ browser, baseURL }) => {
  const evidence = (name: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(`DEMO: ${name}`) });
  for (const locale of ['en', 'ar'] as const) {
    const copy = locale === 'ar' ? ar : en;
    const context = await browser.newContext({ ...SIZES[0].options, baseURL: baseURL!, colorScheme: 'light', locale: locale === 'ar' ? 'ar-LB' : 'en-US' });
    await context.addCookies([
      { name: 'bt-theme', value: 'light', url: baseURL!, sameSite: 'Lax' },
      { name: 'bt-locale', value: locale, url: baseURL!, sameSite: 'Lax' },
    ]);
    const page = await context.newPage();
    try {
      await serve(page, CASES[1]);
      await page.goto(`/${locale}/seller/verification`);
      await page.locator('input[name="identity_evidence"]').setInputFiles(evidence('identity.txt'));
      await page.locator('input[name="possession_evidence"]').setInputFiles(evidence('possession.txt'));
      await page.getByRole('button', { name: copy.sendApplication }).click();
      await expect(page.locator(':focus'), 'the focused block names the new state').toContainText(copy.pending);
    } finally {
      await context.close();
    }
  }
});
