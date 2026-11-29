import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * Watches and Search are one destination.
 * The sidebar and the phone dock draw one Watches entry and no Search entry,
 * and the old search address lands on Watches with its query kept, in one
 * permanent redirect.
 */

const COPY = {
  en: { watches: 'Watches', search: 'Search', dock: 'Main destinations' },
  ar: { watches: 'الساعات', search: 'البحث', dock: 'الوجهات الرئيسية' },
} as const;

type Locale = keyof typeof COPY;

/** The kinds of person the local test stack seeds, each with its own account. */
const SEEDED_PEOPLE = ['buyer', 'private seller', 'applicant', 'dealer member', 'brand member', 'operator'] as const;

async function expectOneWatchesEntry(navigation: Locator, locale: Locale) {
  const t = COPY[locale];
  await expect(navigation).toBeVisible();
  await expect(navigation.getByRole('link', { name: t.watches, exact: true })).toHaveCount(1);
  await expect(navigation.getByRole('link', { name: t.search, exact: true })).toHaveCount(0);
  await expect(navigation.locator(`a[href="/${locale}/watches"]`)).toHaveCount(1);
  await expect(navigation.locator(`a[href^="/${locale}/search"]`)).toHaveCount(0);
}

async function sidebar(page: Page, locale: Locale) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/${locale}/watches`);
  return page.locator('.bt-shell-rail .bt-shell-navigation');
}

async function dock(page: Page, locale: Locale) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${locale}/watches`);
  return page.getByRole('navigation', { name: COPY[locale].dock, exact: true });
}

for (const locale of ['en', 'ar'] as const) {
  test.describe(`one Watches entry in ${locale}`, () => {
    test('the sidebar shows one Watches entry and no Search for a guest', async ({ page }) => {
      await expectOneWatchesEntry(await sidebar(page, locale), locale);
    });

    test('the phone dock shows one Watches entry and no Search for a guest', async ({ page }) => {
      await expectOneWatchesEntry(await dock(page, locale), locale);
    });

    // These rows sign in through the seeded people fixture
    // (tests/browser/fixtures/people.ts), one session per kind of person.
    for (const person of SEEDED_PEOPLE) {
      test.fixme(`the sidebar and the phone dock show one Watches entry and no Search for the ${person}`, async ({ page }) => {
        await expectOneWatchesEntry(await sidebar(page, locale), locale);
        await expectOneWatchesEntry(await dock(page, locale), locale);
      });
    }
  });
}

test.describe('the old search address', () => {
  test('/en/search?q=Seiko lands on /en/watches?q=Seiko in one permanent redirect with Seiko in the search box', async ({ page }) => {
    const response = await page.goto('/en/search?q=Seiko');
    expect(new URL(page.url()).pathname).toBe('/en/watches');
    expect(new URL(page.url()).search).toBe('?q=Seiko');
    const first = response!.request().redirectedFrom();
    expect(first, 'the old address redirects').not.toBeNull();
    expect(first!.redirectedFrom(), 'in a single hop').toBeNull();
    expect((await first!.response())!.status()).toBe(308);
    await expect(page.locator('.discovery-search input[name="q"]')).toHaveValue('Seiko');
  });

  for (const { cookie, locale } of [{ cookie: undefined, locale: 'en' }, { cookie: 'ar', locale: 'ar' }] as const) {
    test(`/search?q=Seiko lands on /${locale}/watches?q=Seiko in one hop`, async ({ page, context, baseURL }) => {
      if (cookie) await context.addCookies([{ name: 'bt-locale', value: cookie, url: baseURL!, sameSite: 'Lax' }]);
      const response = await page.goto('/search?q=Seiko');
      expect(new URL(page.url()).pathname).toBe(`/${locale}/watches`);
      expect(new URL(page.url()).search).toBe('?q=Seiko');
      const first = response!.request().redirectedFrom();
      expect(first!.redirectedFrom(), 'in a single hop').toBeNull();
      expect((await first!.response())!.status()).toBe(308);
      await expect(page.locator('.discovery-search input[name="q"]')).toHaveValue('Seiko');
    });
  }
});
