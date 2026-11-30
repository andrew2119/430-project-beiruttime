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
const PAGES = ['/en/watches', '/ar/watches', '/en/settings'] as const;

for (const path of PAGES) for (const theme of THEMES) {
  test(`${path} in ${theme}: the contrast scan decides and finds nothing under 4.5:1`, async ({ page, baseURL }) => {
    await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    // Scan the page at rest, as a person reads it: once its loading placeholders are gone
    // and nothing is still drawing in, since text mid-way through a fade or a colour change
    // reads as low contrast. Endless pulses and scroll-linked effects never finish, so they
    // do not count as drawing in.
    await expect.poll(() => page.evaluate(async () => {
      if (document.querySelector('[aria-busy="true"], .pg-skeleton, .bt-skeleton, .bt-row-skeleton')) return -1;
      const drawing = () => document.getAnimations().filter(animation => animation.playState === 'running' && animation.timeline === document.timeline && animation.effect?.getTiming().iterations !== Infinity);
      const first = drawing();
      await Promise.all(first.map(animation => animation.finished.catch(() => undefined)));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return first.length + drawing().length;
    }), { timeout: 15_000 }).toBe(0);
    const result = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
    expect(result.incomplete.filter(rule => rule.error).map(rule => `${rule.id}: ${rule.error?.message}`)).toEqual([]);
    expect([...result.passes, ...result.violations].flatMap(rule => rule.nodes).length).toBeGreaterThan(0);
    expect(result.violations.flatMap(rule => rule.nodes.map(node => node.target.join(' ')))).toEqual([]);
  });
}
