import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

/**
 * The contrast scan must decide. When the scanner meets one computed colour it
 * cannot read, it reports its whole contrast rule as undecided with an error:
 * no failures and no passes, so a page in that state passes with nothing
 * checked. Each page here, in each theme, must come back without an error,
 * with text it judged and with no failures.
 */

const THEMES = ['light', 'dark'] as const;
const PAGES = ['/en', '/ar', '/en/watches', '/ar/watches', '/en/settings'] as const;

for (const path of PAGES) for (const theme of THEMES) {
  test(`${path} in ${theme}: the contrast scan decides and finds nothing under 4.5:1`, async ({ page, baseURL }) => {
    await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    const result = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
    expect(result.incomplete.filter(rule => rule.error).map(rule => `${rule.id}: ${rule.error?.message}`)).toEqual([]);
    expect([...result.passes, ...result.violations].flatMap(rule => rule.nodes).length).toBeGreaterThan(0);
    expect(result.violations.flatMap(rule => rule.nodes.map(node => node.target.join(' ')))).toEqual([]);
  });
}
