import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import en from '../../../features/listing-editor/en.json';
import ar from '../../../features/listing-editor/ar.json';

/*
 * A signed-out visitor to the seller listings or to one listing is only asked to sign in. A signed-in
 * seller walks one draft through its four steps: the watch facts, the condition and modification
 * disclosure, missing papers said plainly, the public photos, and the review that gates publishing.
 * Each state is pictured at 1440 and 390 wide, in English and Arabic.
 */

const API = '/api/web/v1';
const REFRESH = `${API}/identity/v1/accounts/refresh`;
const BASE = `${API}/catalog/v1/seller/listings`;
const LISTING = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
const SUBJECT = '00000009-2a4d-4e6f-8a9b-000000000002';
const PHOTO = readFileSync(path.resolve(__dirname, '../../../public/demo/watches/seiko-skx007.jpg'));
const SIZES = [
  { name: '1440', options: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  { name: '390', options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
] as const;

const seller = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: SUBJECT, email: 'seller@example.test', display_name: 'Test Seller' },
  principal: { actor: { subject_id: SUBJECT, session_id: 'session-8', organization_id: null }, roles: ['buyer', 'private_seller'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-8',
};
const draft = {
  id: LISTING, revision: 4, status: 'draft', seller_type: 'private', seller_label: 'Test Seller',
  physical_watch_id: '6b7c8d9e-0f1a-4b2c-8d3e-4f5a6b7c8d9e', is_demo: true, is_hidden: false,
  photo_ids: ['photo-1', 'photo-2'], cover_id: 'photo-1', published_at: null, updated_at: '2026-11-29T16:20:00Z',
  rules_version: null, fee_snapshot: null,
  facts: {
    brand: 'Seiko', model: 'Diver automatic', reference: 'SKX007', year: 2014,
    condition: 'Light desk-diving marks on the bracelet; crystal clear.',
    component_wear: { case: 'Fine hairlines on the bezel edge', bracelet: 'Light marks on the clasp' },
    location: 'Beirut', included: ['box'], no_documents: true, modified: true,
    modifications: [{ component: 'Bezel insert', provenance: 'aftermarket', modifier: 'Independent watchmaker', warranty_issuer: '', notes: 'Original insert kept and included.' }],
    ownership_confirmed: true, sale_mode: 'fixed_price', currency: 'USD', price_minor: 32500,
  },
};
const media = { items: ['photo-1', 'photo-2'].map((id) => ({ id, kind: 'public_photo', mime: 'image/jpeg', width: 1200, height: 1200, credit: null })) };

/** Signs the seller in and answers the listings, the draft, its photos and their files; anything else is missing. */
async function serve(page: Page, signedIn: boolean) {
  await page.route('**/api/**', async (route) => {
    const request = route.request(), where = new URL(request.url()).pathname;
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() === 'POST' && where === REFRESH) return signedIn ? reply(seller) : reply({ error: { code: 'unauthorized', request_id: 'create-listing' } }, 401);
    if (signedIn && request.method() === 'GET' && where === BASE) return reply({ items: [draft], next_cursor: null, counts: { draft: 1, publication_pending: 0, published: 0 } });
    if (signedIn && where === `${BASE}/${LISTING}`) return reply(draft);
    if (signedIn && where === `${BASE}/${LISTING}/media`) return reply(media);
    if (signedIn && where.startsWith(`${BASE}/${LISTING}/media/`)) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: PHOTO });
    return reply({ error: { code: 'unavailable', request_id: 'create-listing' } }, 404);
  });
}

async function shoot(page: Page, info: TestInfo, name: string) {
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: nothing runs off the side`).toBe(true);
  await page.waitForTimeout(800);
  const file = info.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path: file, contentType: 'image/png' });
}

async function open(browser: Browser, baseURL: string, locale: 'en' | 'ar', size: (typeof SIZES)[number], signedIn: boolean) {
  const context = await browser.newContext({ ...size.options, baseURL, colorScheme: 'light', locale: locale === 'ar' ? 'ar-LB' : 'en-US' });
  await context.addCookies([
    { name: 'bt-theme', value: 'light', url: baseURL, sameSite: 'Lax' },
    { name: 'bt-locale', value: locale, url: baseURL, sameSite: 'Lax' },
  ]);
  const page = await context.newPage();
  await serve(page, signedIn);
  return { context, page };
}

test('a signed-out visitor to the seller listings or one listing is only asked to sign in', async ({ browser, baseURL }, info) => {
  for (const size of SIZES) for (const locale of ['en', 'ar'] as const) {
    const copy = locale === 'ar' ? ar : en, { context, page } = await open(browser, baseURL!, locale, size, false);
    try {
      await page.goto(`/${locale}/seller/listings`);
      await expect(page.locator('main').getByText(copy.listingsSignIn, { exact: true })).toBeVisible();
      await expect(page.locator('main').getByRole('button', { name: copy.newListing })).toHaveCount(0);
      await shoot(page, info, `listings-guest-${locale}-${size.name}`);
      await page.goto(`/${locale}/seller/listings/${LISTING}`);
      await expect(page.locator('main').getByText(copy.editorSignIn, { exact: true })).toBeVisible();
      await expect(page.locator('main').getByRole('link', { name: copy.signIn })).toHaveAttribute('href', `/${locale}/account?next=${encodeURIComponent(`/seller/listings/${LISTING}`)}`);
      await shoot(page, info, `listing-guest-${locale}-${size.name}`);
    } finally {
      await context.close();
    }
  }
});

test('a seller prepares one listing through facts, disclosure, photos and review', async ({ browser, baseURL }, info) => {
  for (const size of SIZES) for (const locale of ['en', 'ar'] as const) {
    const copy = locale === 'ar' ? ar : en, { context, page } = await open(browser, baseURL!, locale, size, true);
    try {
      await page.goto(`/${locale}/seller/listings/${LISTING}`);
      const main = page.locator('main');
      await expect(main.getByRole('heading', { name: copy.facts, exact: true })).toBeVisible();
      await expect(main.getByText(copy.noDocuments, { exact: true }).first()).toBeVisible();
      await shoot(page, info, `listing-facts-${locale}-${size.name}`);
      const steps = [['disclosure', copy.disclosure, copy.disclosure], ['photos', copy.photos, copy.publicPhotos], ['review', copy.review, copy.review]] as const;
      for (const [name, label, heading] of steps) {
        await main.getByRole('button', { name: label, exact: true }).last().click();
        await expect(main.getByRole('heading', { name: heading, exact: true })).toBeVisible();
        if (name === 'review') await expect(main.getByText(copy.noDocuments, { exact: true }).first()).toBeVisible();
        if (name === 'photos') await expect(main.locator('img').first()).toBeVisible();
        await page.evaluate(() => scrollTo(0, 0));
        await shoot(page, info, `listing-${name}-${locale}-${size.name}`);
      }
    } finally {
      await context.close();
    }
  }
});

test('a seller sees the whole page title, with no button over it', async ({ browser, baseURL }, info) => {
  for (const size of SIZES) for (const locale of ['en', 'ar'] as const) {
    const copy = locale === 'ar' ? ar : en, { context, page } = await open(browser, baseURL!, locale, size, true);
    try {
      await page.goto(`/${locale}/seller/listings`);
      const title = page.getByRole('heading', { level: 1, name: copy.title, exact: true });
      await expect(title).toBeVisible();
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      await page.evaluate(() => document.fonts.ready);
      const clash = await title.evaluate((h1) => {
        const range = document.createRange();
        range.selectNodeContents(h1);
        const text = range.getBoundingClientRect();
        const covers = [...document.querySelectorAll<HTMLElement>('button, a, [role="button"]')].filter((el) => {
          if (el.contains(h1) || !el.checkVisibility()) return false;
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.left < text.right - 1 && box.right > text.left + 1 && box.top < text.bottom - 1 && box.bottom > text.top + 1;
        }).map((el) => el.getAttribute('aria-label') || el.textContent?.trim());
        return { covers, cut: h1.scrollWidth > h1.clientWidth + 1 };
      });
      expect(clash, `${locale} ${size.name}: the title is whole and nothing sits over it`).toEqual({ covers: [], cut: false });
      await shoot(page, info, `listings-seller-${locale}-${size.name}`);
    } finally {
      await context.close();
    }
  }
});
