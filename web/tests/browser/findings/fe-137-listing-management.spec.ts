import { expect, test, type Page } from '@playwright/test';
import { chooseTheme } from '../fixtures/worst-case';
import { shot } from '../visual/shot';

/**
 * Census row F9: /seller/lifecycle offered no way to pause or relist a listing. A seller now pauses a
 * published listing, resumes it and relists a withdrawn one, and is told why a held watch cannot change.
 */
const api = '/api/web/v1', listings = `${api}/catalog/v1/seller/listings`;
const SELLER = '9a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d';
const session = { access_token: 'test-token', token_type: 'Bearer', expires_in: 900, account: { id: SELLER, email: 'seller@example.test', display_name: 'Test Seller' }, principal: { actor: { subject_id: SELLER, session_id: 'session-1', organization_id: null }, roles: ['buyer', 'private_seller'], permissions: [], organizations: [], organization_grants: [] }, access_fingerprint: 'fingerprint-1' };
const row = (end: number, status: string, brand: string, model: string) => ({ id: `00000000-0000-4000-8000-00000000000${end}`, status, revision: 3, is_demo: false, is_hidden: false, facts: { brand, model } });

async function serve(page: Page) {
  const items = [row(1, 'published', 'Omega', 'Speedmaster Professional'), row(2, 'published', 'Rolex', 'Datejust'), row(3, 'withdrawn', 'Longines', 'Heritage Diver'), row(4, 'draft', 'Tissot', 'Visodate')];
  const asked: { path: string; revision: string; key: string }[] = [];
  await page.route((url) => url.pathname.startsWith(`${api}/identity/`) || url.pathname.startsWith(listings), async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === `${api}/identity/v1/accounts/refresh`) return json(session);
    if (path === listings && request.method() === 'GET') return json({ items, next_cursor: null });
    const change = path.match(/\/([0-9a-f-]{36})\/(pause|resume|relist)$/);
    const item = change && items.find((entry) => entry.id === change[1]);
    if (change && item && request.method() === 'POST') {
      asked.push({ path, revision: request.headers()['if-match'] ?? '', key: request.headers()['idempotency-key'] ?? '' });
      // The second watch has an order against it.
      if (item.facts.brand === 'Rolex') return json({ error: { code: 'listing_committed', message: 'held', request_id: 'test' } }, 409);
      item.status = change[2] === 'pause' ? 'paused' : change[2] === 'resume' ? 'published' : 'draft';
      if (change[2] !== 'resume') item.revision += 1;
      return json(item);
    }
    return json({ error: { code: 'unavailable', request_id: 'test' } }, 503);
  });
  return asked;
}

const COPY = {
  en: { pause: 'Pause', resume: 'Resume', relist: 'Relist', paused: 'Paused. Buyers no longer see this listing.', resumed: 'This listing is on sale again.', relisted: 'This listing is a draft again. Open it to review and publish it.', held: 'An order, bid or auction holds this watch, so the listing cannot be changed now.', renewal: 'Listings stay up until sold or withdrawn, so there is nothing to renew' },
  ar: { pause: 'إيقاف مؤقت', resume: 'استئناف', relist: 'إعادة الإعلان', paused: 'أُوقف الإعلان مؤقتاً. لم يعد المشترون يرونه.', resumed: 'عاد هذا الإعلان إلى البيع.', relisted: 'عاد هذا الإعلان مسودة. افتحه لمراجعته ونشره.', held: 'يرتبط بهذه الساعة طلب أو مزايدة أو مزاد، لذا لا يمكن تغيير الإعلان الآن.', renewal: 'تبقى الإعلانات منشورة حتى بيعها أو سحبها، فلا حاجة إلى تجديدها' },
} as const;
const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

for (const locale of ['en', 'ar'] as const) for (const screen of SCREENS) {
  const t = COPY[locale];

  test(`a seller pauses, resumes and relists listings (${locale}, ${screen.width} wide)`, async ({ page, context, baseURL }) => {
    await page.setViewportSize(screen);
    await chooseTheme(context, baseURL!, 'light');
    const asked = await serve(page);
    await page.goto(`/${locale}/seller/lifecycle`);
    await expect(page.getByText(t.renewal)).toBeVisible();
    const first = 'Omega Speedmaster Professional';
    await page.getByRole('button', { name: `${t.pause}: ${first}`, exact: true }).click();
    await expect(page.getByText(t.paused)).toBeVisible();
    await shot(page, `census-f9-listing-paused-${locale}-${screen.width}`);

    await page.getByRole('button', { name: `${t.pause}: Rolex Datejust`, exact: true }).click();
    await expect(page.getByText(t.held)).toBeVisible();
    await shot(page, `census-f9-listing-held-${locale}-${screen.width}`);

    await page.getByRole('button', { name: `${t.resume}: ${first}`, exact: true }).click();
    await expect(page.getByText(t.resumed)).toBeVisible();
    await page.getByRole('button', { name: `${t.relist}: Longines Heritage Diver`, exact: true }).click();
    await expect(page.getByText(t.relisted)).toBeVisible();
    expect(asked.map((entry) => [entry.path.split('/').pop(), entry.revision])).toEqual([['pause', '3'], ['pause', '3'], ['resume', '4'], ['relist', '3']]);
    expect(new Set(asked.map((entry) => entry.key)).size).toBe(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(page, `census-f9-listing-relisted-${locale}-${screen.width}`);
  });
}
