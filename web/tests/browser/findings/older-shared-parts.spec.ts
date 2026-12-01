import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import listingEn from '../../../features/listing-editor/en.json';
import listingAr from '../../../features/listing-editor/ar.json';
import withdrawEn from '../../../features/withdrawal/en.json';
import withdrawAr from '../../../features/withdrawal/ar.json';
import requestEn from '../../../features/request-drafts/en.json';
import requestAr from '../../../features/request-drafts/ar.json';

/*
 * The older shared parts still in use, after their props were named one by one:
 * an error state is announced as an alert, the header's busy action turns with the
 * shared wait mark, the older text area on the private request form still types and
 * keeps its limits, and the older button link still leads where it says with its raised look.
 * Each is checked at 1440 and 390 wide, in English and Arabic. Every record is sample data.
 */

const API = '/api/web/v1';
const REFRESH = `${API}/identity/v1/accounts/refresh`;
const BASE = `${API}/catalog/v1/seller/listings`;
const DRAFTS = `${API}/catalog/v1/request-drafts`;
const REQUEST = '3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b';
const BRAND = '6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
const LISTING = '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
const SUBJECT = '0000000a-3b5c-4d7e-8f9a-00000000000a';
const SIZES = [
  { name: '1440', options: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  { name: '390', options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
] as const;
const LOCALES = ['en', 'ar'] as const;

const seller = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: SUBJECT, email: 'seller@example.test', display_name: 'Test Seller' },
  principal: { actor: { subject_id: SUBJECT, session_id: 'session-older', organization_id: null }, roles: ['buyer', 'private_seller'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-older',
};
const draft = {
  id: LISTING, revision: 2, status: 'draft', seller_type: 'private', seller_label: 'Test Seller',
  physical_watch_id: '8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a', is_demo: true, is_hidden: false,
  photo_ids: [], cover_id: null, published_at: null, updated_at: '2026-11-29T16:20:00Z', rules_version: null, fee_snapshot: null,
  facts: {
    brand: 'Sample', model: 'Field automatic', reference: 'S-200', year: 2018, condition: 'Light marks on the clasp.',
    component_wear: {}, location: 'Beirut', included: ['box'], no_documents: false, modified: false, modifications: [],
    ownership_confirmed: true, sale_mode: 'fixed_price', currency: 'USD', price_minor: 42000,
  },
};

const privateRequest = {
  id: REQUEST, revision: 1, updated_at: '2026-11-28T09:00:00Z', status: 'draft', approved: false, payment_authority: false, submitted_request_id: null,
  configuration_id: null, configuration_revision: null, brand_id: BRAND, kind: 'customization', watch_context: 'undecided', watch_reference: '',
  scope_intent: 'Engrave the case back.', notes: '', options: {},
};

type Answers = { signedIn: boolean; listingsDown?: boolean };

/** Answers the seller's session, the draft and its empty photos, and one private request; a save is held open; anything else is missing. */
async function serve(page: Page, { signedIn, listingsDown = false }: Answers) {
  await page.route('**/api/**', async (route) => {
    const request = route.request(), where = new URL(request.url()).pathname;
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() === 'POST' && where === REFRESH) return signedIn ? reply(seller) : reply({ error: { code: 'unauthorized', request_id: 'older-parts' } }, 401);
    if (signedIn && request.method() === 'GET' && where === BASE) return listingsDown
      ? reply({ error: { code: 'unavailable', request_id: 'older-parts' } }, 503)
      : reply({ items: [draft], next_cursor: null, counts: { draft: 1, publication_pending: 0, published: 0 } });
    // The save stays under way, so the header shows its wait for as long as the test looks.
    if (signedIn && request.method() === 'PUT' && where === `${BASE}/${LISTING}`) return new Promise<void>(() => {});
    if (signedIn && where === `${BASE}/${LISTING}`) return reply(draft);
    if (signedIn && where === `${BASE}/${LISTING}/media`) return reply({ items: [] });
    if (signedIn && where === DRAFTS) return reply({ items: [privateRequest], total: 1, next_cursor: null });
    if (signedIn && where === `${DRAFTS}/${REQUEST}`) return reply(privateRequest);
    if (signedIn && where === `${DRAFTS}/${REQUEST}/readiness`) return reply({ draft: privateRequest, brand: { status: 'available' }, options: { status: 'available', data: { items: [] } }, intake: { status: 'unavailable' }, sections: {} });
    if (signedIn && where === `${API}/catalog/v1/request-draft-catalogue`) return reply({ status: 'available', data: { items: [{ id: BRAND, name: 'Atelier Cedar' }], next_after: null } });
    return reply({ error: { code: 'unavailable', request_id: 'older-parts' } }, 404);
  });
}

async function open(browser: Browser, baseURL: string, locale: (typeof LOCALES)[number], size: (typeof SIZES)[number], answers: Answers) {
  const context = await browser.newContext({ ...size.options, baseURL, colorScheme: 'light', locale: locale === 'ar' ? 'ar-LB' : 'en-US' });
  await context.addCookies([
    { name: 'bt-theme', value: 'light', url: baseURL, sameSite: 'Lax' },
    { name: 'bt-locale', value: locale, url: baseURL, sameSite: 'Lax' },
  ]);
  const page = await context.newPage();
  await serve(page, answers);
  return { context, page };
}

async function picture(page: Page, info: TestInfo, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: nothing runs off the side`).toBe(true);
  const file = info.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path: file, contentType: 'image/png' });
}

test('a seller whose listings cannot load hears the error state as an alert', async ({ browser, baseURL }, info) => {
  for (const size of SIZES) for (const locale of LOCALES) {
    const copy = locale === 'ar' ? listingAr : listingEn, { context, page } = await open(browser, baseURL!, locale, size, { signedIn: true, listingsDown: true });
    try {
      await page.goto(`/${locale}/seller/listings`);
      const state = page.locator('main .state[data-kind="error"]');
      await expect(state.getByRole('heading', { name: copy.errorTitle, exact: true })).toBeVisible();
      await expect(state, 'the error state itself is the alert').toHaveAttribute('role', 'alert');
      await picture(page, info, `older-state-error-${locale}-${size.name}`);
    } finally {
      await context.close();
    }
  }
});

test('the older text area on the private request form types within its limits', async ({ browser, baseURL }, info) => {
  for (const size of SIZES) for (const locale of LOCALES) {
    const copy = locale === 'ar' ? requestAr : requestEn, { context, page } = await open(browser, baseURL!, locale, size, { signedIn: true });
    try {
      await page.goto(`/${locale}/custom-requests?draft=${REQUEST}`);
      const scope = page.locator('main').getByRole('textbox', { name: copy.scope, exact: true });
      await expect(scope).toHaveValue(privateRequest.scope_intent);
      await expect(scope).toHaveAttribute('maxlength', '1000');
      await expect(scope).toHaveClass(/\bui-textarea\b/);
      await scope.fill('Engrave the case back with our initials.');
      await expect(scope).toHaveValue('Engrave the case back with our initials.');
      await picture(page, info, `older-text-area-${locale}-${size.name}`);
    } finally {
      await context.close();
    }
  }
});

test('the busy save in the header turns with the shared wait mark', async ({ browser, baseURL }, info) => {
  for (const size of SIZES) for (const locale of LOCALES) {
    const copy = locale === 'ar' ? listingAr : listingEn, { context, page } = await open(browser, baseURL!, locale, size, { signedIn: true });
    try {
      await page.goto(`/${locale}/seller/listings/${LISTING}`);
      const notes = page.locator('main').getByRole('textbox', { name: copy.condition, exact: true });
      await expect(notes).toHaveValue(draft.facts.condition);
      await notes.fill('Light marks on the clasp. Serviced in 2025.');

      const save = page.locator('.hx-act-primary');
      await expect(save).toBeEnabled();
      await save.click();
      await expect(save).toHaveAttribute('aria-busy', 'true');
      await expect(save).toHaveAttribute('aria-label', copy.working);
      const mark = save.locator('svg').first();
      await expect(mark).toHaveClass(/\bbt-spin\b/);
      expect(await mark.evaluate((icon) => getComputedStyle(icon).animationName), 'the wait turns with the shared mark').toBe('bt-spin');
      await picture(page, info, `older-busy-save-${locale}-${size.name}`);
    } finally {
      await context.close();
    }
  }
});

test('the older button link still leads to sign-in with its raised look', async ({ browser, baseURL }, info) => {
  for (const size of SIZES) for (const locale of LOCALES) {
    const copy = locale === 'ar' ? withdrawAr : withdrawEn, { context, page } = await open(browser, baseURL!, locale, size, { signedIn: false });
    try {
      await page.goto(`/${locale}/seller/withdrawals`);
      const link = page.locator('main').getByRole('link', { name: copy.signIn, exact: true });
      await expect(link).toHaveAttribute('href', `/${locale}/account?next=%2Fseller%2Fwithdrawals`);
      await expect(link).toHaveClass(/\bui-chonk\b/);
      await expect(link).toHaveClass(/\bpg-chonk-primary\b/);
      await expect(link.locator('> span')).toHaveText(copy.signIn);
      await picture(page, info, `older-button-link-${locale}-${size.name}`);
    } finally {
      await context.close();
    }
  }
});
