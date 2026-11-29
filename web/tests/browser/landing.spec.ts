import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * The bare address sends each person to the page they work from, in their language.
 * A guest lands on Watches; each signed-in kind of person lands on their own page,
 * and the brand mark and the Settings back link open that same page directly.
 * Back from the landing page never returns to the bare address.
 */

const GUEST = [
  { address: '/en', locale: 'en' },
  { address: '/en/', locale: 'en' },
  { address: '/ar', locale: 'ar' },
] as const;

for (const { address, locale } of GUEST) {
  test(`a guest opening ${address} lands on Watches in ${locale}, and Back leaves the site`, async ({ page }) => {
    await page.goto('about:blank');
    await page.goto(address);
    await expect(page).toHaveURL(new RegExp(`/${locale}/watches$`));
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('main h1')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL('about:blank');
  });
}

/**
 * The signed-in people come from the browser suite's seeded people
 * (tests/browser/fixtures/people.ts), which the local test stack seeds one made-up
 * account for each. Until that fixture exists these cases are skipped, not passed.
 */
type Person = 'buyer' | 'privateSeller' | 'applicant' | 'dealer' | 'brand' | 'operator';
type People = { signInAs: (context: BrowserContext, page: Page, person: Person) => Promise<void> };
const PEOPLE_FIXTURE = path.resolve(__dirname, 'fixtures/people.ts');

const LANDINGS: { person: Person; landing: RegExp; back: Record<'en' | 'ar', string> }[] = [
  { person: 'buyer', landing: /\/buyer$/, back: { en: 'Back to my buying', ar: 'العودة إلى مشترياتي' } },
  { person: 'applicant', landing: /\/seller\/dashboard$/, back: { en: 'Back to seller workspace', ar: 'العودة إلى لوحة البائع' } },
  { person: 'privateSeller', landing: /\/seller\/dashboard$/, back: { en: 'Back to seller workspace', ar: 'العودة إلى لوحة البائع' } },
  { person: 'dealer', landing: /\/seller\/dashboard\?organization_id=[^&]+$/, back: { en: 'Back to seller workspace', ar: 'العودة إلى لوحة البائع' } },
  { person: 'brand', landing: /\/seller\/dashboard\?organization_id=[^&]+$/, back: { en: 'Back to seller workspace', ar: 'العودة إلى لوحة البائع' } },
  { person: 'operator', landing: /\/operations\/dashboard$/, back: { en: 'Back to operations', ar: 'العودة إلى العمليات' } },
];

for (const { person, landing, back } of LANDINGS) {
  for (const locale of ['en', 'ar'] as const) {
    test(`${person} reaches their landing from the bare address, the brand mark and the Settings back link in ${locale}`, async ({ context, page }) => {
      test.skip(!existsSync(PEOPLE_FIXTURE), 'needs the seeded people fixture (tests/browser/fixtures/people.ts)');
      const people = (await import(PEOPLE_FIXTURE)) as People;
      await people.signInAs(context, page, person);
      const at = new RegExp(`/${locale}${landing.source}`);

      await page.goto('about:blank');
      await page.goto(`/${locale}`);
      await expect(page).toHaveURL(at);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await page.goBack();
      await expect(page).toHaveURL('about:blank');

      await page.goto(`/${locale}/settings`);
      const backLink = page.getByRole('link', { name: back[locale], exact: true });
      await expect(backLink).toBeVisible();
      await backLink.click();
      await expect(page).toHaveURL(at);

      await page.goto(`/${locale}/settings`);
      await page.locator('a.bt-shell-brand:visible').first().click();
      await expect(page).toHaveURL(at);
    });
  }
}
