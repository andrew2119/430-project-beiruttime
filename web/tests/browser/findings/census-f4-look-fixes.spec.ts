import { expect, test, type Page } from '@playwright/test';

/*
 * Two look faults from the F4 walk.
 * Personalize split its note about a brand with no published options into three
 * lines (verb, brand, the rest), because the note box lays out each piece on its
 * own row; the note now reads as one sentence that wraps where the words do.
 * A seller page highlighted Watches in the menu; the menu cannot tell a business
 * from a private seller without reading the profile, so a seller page marks no row.
 */

const api = '/api/web/v1';
const BRAND = '3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a';
const SELLER = '8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b';
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;

type Answers = Record<string, ((url: URL) => unknown) | undefined>;

const awaiting: Answers = {
  [`${api}/catalog/v1/brand-options/brands`]: () => ({ items: [], next_after: null }),
  [`${api}/identity/v2/businesses`]: () => ({
    items: [{ id: BRAND, public_name: 'Sample Brand', kind: 'brand', capabilities: ['customization'], state: 'active', revision: 1, sample: true, platform_onboarded: true, authenticated_business: true, independent_watch_authentication_required: false }],
    page: 1, page_size: 25, total: 1,
  }),
};

const profile = (kind: 'dealer' | 'private'): Answers => ({
  [`${api}/identity/v1/public-profiles/${SELLER}`]: url => ({
    schema_version: 'public-profile.v1', subject_id: SELLER, operation_id: url.searchParams.get('operation_id'), revision: 1, state: 'ready',
    identity: { name: 'Sample Dealer', city: 'Beirut', kind, member_since: '2026-01-01T00:00:00Z', verification: kind === 'private' ? 'private_seller_approved' : 'dealer_business_verified', logo: null, banner: null },
    sales: { state: 'ready', released_count: 0 },
    reviews: { state: 'ready', distribution: [0, 0, 0, 0, 0] },
    listings: { state: 'ready', page: 1, page_size: 20, total: 0, items: [] },
  }),
});

/** A guest: only the listed reads answer; the session refresh is refused and anything else is an outage. */
async function serve(page: Page, answers: Answers) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const answer = answers[url.pathname];
    const status = answer ? 200 : url.pathname === `${api}/identity/v1/accounts/refresh` ? 401 : 503;
    const body = answer ? answer(url) : { error: { code: status === 401 ? 'unauthorized' : 'unavailable', request_id: 'census-f4' } };
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

for (const locale of ['en', 'ar'] as const) {
  for (const [size, viewport] of Object.entries(SIZES)) {
    test(`the unpublished brand note reads as one sentence in ${locale} at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await serve(page, awaiting);
      await page.goto(`/${locale}/customize`);
      const note = page.locator('.bo-awaiting .notice');
      await expect(note).toHaveCount(1);
      await expect(note.locator('bdi')).toContainText('Sample Brand');
      const layout = await note.evaluate(box => {
        const sentence = box.firstElementChild as HTMLElement;
        const name = sentence.querySelector('bdi')!.getBoundingClientRect();
        const lines = [...sentence.getClientRects()];
        return { pieces: box.childNodes.length, lines: lines.length, nameOnFirstLine: Math.abs(name.top - lines[0].top) < 2 };
      });
      expect(layout.pieces, 'the sentence is one piece of the note box').toBe(1);
      expect(layout.nameOnFirstLine, 'the brand sits on the line its verb starts').toBe(true);
      if (size === 'desktop') expect(layout.lines, 'the sentence wraps at most once at 1440').toBeLessThanOrEqual(2);
    });

    for (const kind of ['dealer', 'private'] as const) {
      test(`a ${kind} seller page highlights no menu row in ${locale} at ${size}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await serve(page, profile(kind));
        await page.goto(`/${locale}/sellers/${SELLER}`);
        await expect(page.locator('main h2.bt-heading').first()).toBeVisible();
        await expect(page.locator('nav a[aria-current="page"]')).toHaveCount(0);
      });
    }
  }
}
