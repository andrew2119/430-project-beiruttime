import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openRoute, PAGE_ROUTES } from '../helpers/page-routes';

/**
 * The contrast scan must decide. When the scanner meets one computed colour it
 * cannot read, it reports its whole contrast rule as undecided with an error:
 * no failures and no passes, so a page in that state passes with nothing
 * checked. Every page the app serves, in both languages and both themes, as a
 * visitor meets it, must come back without an error, with text it judged and
 * with no failures.
 */

const THEMES = ['light', 'dark'] as const;
const LOCALES = ['en', 'ar'] as const;

for (const route of PAGE_ROUTES) for (const locale of LOCALES) for (const theme of THEMES) {
  test(`/${locale}${route} in ${theme}: the contrast scan decides and finds nothing under 4.5:1`, async ({ page, baseURL }) => {
    // A dynamic route opens its parent page first to find a real link.
    test.setTimeout(Math.max(test.info().timeout, 60_000));
    await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
    await openRoute(page, locale, route);
    await page.evaluate(() => document.fonts.ready);
    // A page's arrival fade starts when the page hydrates, not when it is served, so a scan taken
    // before that finds nothing drawing and then reads the text mid-fade. An answer wrapped in the arrival
    // fade marks the document root once it has arrived, in the same step that starts the fade.
    if (await page.locator('.bt-arrive[data-page-answer]').count()) await page.waitForSelector('html[data-bt-arrived]', { state: 'attached', timeout: 15_000 });
    // Scan the page at rest, as a person reads it: once its loading placeholders are gone
    // and nothing is still drawing in, since text mid-way through a fade or a colour change
    // reads as low contrast. Endless pulses and scroll-linked effects never finish, so they
    // do not count as drawing in.
    await expect.poll(() => page.evaluate(async () => {
      // The component board shows loading placeholders as specimens; only real loading counts.
      if (document.querySelector(':is([aria-busy="true"], .pg-skeleton, .bt-skeleton, .bt-row-skeleton):not([data-component] *)')) return -1;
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
