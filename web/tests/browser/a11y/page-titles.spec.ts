import { expect, test } from '@playwright/test';

/**
 * Every page names its browser tab "<Page> · Beirut Time" (in Arabic, "<Page> · بيروت
 * تايم"), has one main landmark and exactly one top heading: the page header's title.
 */

const NAMED = [
  ['/en', 'Watches · Beirut Time'],
  ['/ar', 'الساعات · بيروت تايم'],
  ['/en/about', 'About · Beirut Time'],
  ['/en/help', 'Help and policies · Beirut Time'],
  ['/ar/help', 'المساعدة والسياسات · بيروت تايم'],
  ['/en/settings', 'Settings · Beirut Time'],
  ['/ar/settings', 'الإعدادات · بيروت تايم'],
] as const;

for (const [path, title] of NAMED) {
  test(`${path} names its browser tab`, async ({ page }) => {
    await page.goto(path);
    // The bare language address leads to Watches; its tab is named once it lands there.
    if (/^\/(en|ar)$/.test(path)) await page.waitForURL(`**${path}/watches`);
    await expect(page).toHaveTitle(title);
  });
}

const SWEEP = ['/en', '/en/watches', '/ar/watches', '/en/search', '/en/services', '/en/help', '/en/about', '/en/settings', '/ar/settings'] as const;

for (const path of SWEEP) {
  test(`${path} has one page heading and a titled tab`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.locator('main h1')).toHaveCount(1);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page).toHaveTitle(/^.+ · (?:Beirut Time|بيروت تايم)$/);
  });
}
