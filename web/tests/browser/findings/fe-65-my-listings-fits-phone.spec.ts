import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, NAMES, PREFERENCES, TEXT } from '../fixtures/worst-case';
import ar from '../../../features/listing-editor/ar.json';
import en from '../../../features/listing-editor/en.json';

/**
 * My listings on a phone: the heading is whole, nothing is wider than the screen, and every card keeps
 * its price and its status in view, even with the longest names sellers give their watches.
 */
const COPY = { en, ar } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const NAMES_USED = [NAMES.long, TEXT.unbroken, NAMES.arabic, NAMES.mixed, TEXT.title];

const SESSION = {
  access_token: 'sample-access', token_type: 'Bearer', expires_in: 300,
  account: { id: ACCOUNT, email: 'rami.haddad@example.com', display_name: 'Rami Haddad' },
  principal: {
    actor: { subject_id: ACCOUNT, session_id: 'sample-session', organization_id: null },
    roles: ['private_seller'], permissions: ['identity.listings.publish'], organizations: [], organization_grants: [],
  },
  access_fingerprint: 'sample-personal',
};

const ROWS = NAMES_USED.map((brand, index) => ({
  id: `3b9e1d7c-2a4f-4c86-9e15-8d7f6a5b4c3${index}`, revision: 1, status: index % 2 ? 'published' : 'draft',
  seller_type: 'private', seller_label: 'Rami Haddad', physical_watch_id: `9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6${index}`,
  is_demo: false, is_hidden: false,
  facts: {
    brand, model: '', reference: index === 1 ? 'Q1682140-MASTER-ULTRA-THIN-PERPETUAL-PINK-GOLD' : '', year: 2020, condition: 'Excellent',
    component_wear: {}, location: 'Beirut', included: [], no_documents: false, modified: false, modifications: [],
    ownership_confirmed: true, sale_mode: 'fixed_price', currency: 'USD', price_minor: index === 4 ? null : 104_233_918,
  },
  photo_ids: [], cover_id: null, published_at: index % 2 ? '2026-11-12T10:00:00Z' : null, updated_at: '2026-11-20T08:15:00Z',
  rules_version: null, fee_snapshot: null,
}));

for (const { locale, theme } of PREFERENCES) {
  test(`My listings fits a phone in ${locale} ${theme}`, async ({ page, context, baseURL }) => {
    test.skip((page.viewportSize()?.width ?? 0) > 500, 'This finding is about the phone width.');
    const t = COPY[locale];
    await chooseTheme(context, baseURL!, theme);
    await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
    await answerWith(page, '/api/web/v1/catalog/v1/seller/listings', { items: ROWS, next_cursor: null, counts: { draft: 3, publication_pending: 0, published: 2 } });
    await page.goto(localePath(locale, '/seller/listings'));
    const heading = page.getByRole('heading', { level: 1, name: t.title });
    await expect(heading).toBeVisible();
    const width = page.viewportSize()!.width;
    const box = (await heading.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await heading.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(page.locator('.le-watch-row')).toHaveCount(ROWS.length);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const row of await page.locator('.le-watch-row').all()) {
      for (const part of [row.locator('.le-row-price'), row.locator('.le-row-status')]) {
        await expect(part).toBeVisible();
        const place = (await part.boundingBox())!;
        expect(place.x).toBeGreaterThanOrEqual(0);
        expect(place.x + place.width).toBeLessThanOrEqual(width);
      }
    }
    await expect(page.locator('.le-watch-row').nth(4)).toContainText(t.noPrice);
  });
}
