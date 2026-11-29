import { test, expect, type Locator } from '@playwright/test';

/**
 * On a slow phone the drawer has finished closing long before the tapped page arrives.
 * Nothing that runs as it closes may replace that navigation: the page that was tapped
 * opens, and it is still there once everything has settled.
 */

const COPY = {
  en: {
    menu: 'Open navigation',
    drawer: 'Navigation',
    about: 'Your next chapter, carefully considered.',
    account: 'A place for your next chapter.',
  },
  ar: {
    menu: 'افتح قائمة التنقل',
    drawer: 'التنقل',
    about: 'فصلك القادم، باختيار مدروس.',
    account: 'مساحة لفصلك القادم.',
  },
} as const;

const DESTINATIONS = [
  { row: 'a rail row', path: 'about', within: '.bt-shell-navigation' },
  { row: 'a footer row', path: 'account', within: '.bt-shell-profile' },
] as const;

for (const locale of ['en', 'ar'] as const) {
  const t = COPY[locale];
  for (const { row, path, within } of DESTINATIONS) {
    test(`a slow tap on ${row} in the ${locale} drawer opens what was tapped and stays there`, async ({ page, hasTouch }) => {
      const press = (target: Locator) => (hasTouch ? target.tap() : target.click());
      const destination = `/${locale}/${path}`;
      let release!: () => void;
      const arrival = new Promise<void>(resolve => { release = resolve; });
      let held = 0;
      // Held from the first load, so no early fetch can hand the page over before the tap.
      await page.route(url => url.pathname === destination, async route => {
        held += 1;
        await arrival;
        await route.continue();
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/${locale}/watches`);
      // The server draws the desktop rail; it leaves once the phone shell can answer a press.
      await expect(page.locator('.bt-shell-rail'), 'the phone shell has taken over').toHaveCount(0);
      await press(page.getByRole('button', { name: t.menu, exact: true }));
      const drawer = page.getByRole('dialog', { name: t.drawer, exact: true });
      await expect(drawer).toBeVisible();
      const documents: string[] = [];
      page.on('request', request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
      });
      await press(drawer.locator(within).locator(`a[href="${destination}"]`));
      // A closing drawer leaves the accessibility tree before it leaves the page, so wait for the page.
      await expect(page.locator('.bt-navigation-sheet'), 'the drawer has finished closing').toHaveCount(0);
      await expect.poll(() => held, 'the tapped page is being held back').toBeGreaterThan(0);
      // Outlast any step that runs after the closing motion.
      await page.waitForTimeout(800);
      const heading = page.locator('h1').filter({ hasText: t[path] });
      await expect(heading, 'the tapped page has not arrived yet').toHaveCount(0);
      release();
      const arrived = new RegExp(`${destination}$`);
      await expect(heading).toBeVisible();
      await expect(page).toHaveURL(arrived);
      await page.waitForTimeout(800);
      await expect(page).toHaveURL(arrived);
      await expect(heading).toBeVisible();
      expect(documents, 'the tap stays an in-app navigation').toEqual([]);
    });
  }
}
