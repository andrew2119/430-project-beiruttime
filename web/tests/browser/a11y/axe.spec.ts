import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import { describeBreaks, textBreaks } from '../helpers/bounded-boxes';
import { undersizedTargets } from '../helpers/touch-targets';
import { openAtRest, PHONE_WIDTH } from '../visual/at-rest';

/**
 * Accessibility of every page that opens without signing in, in both locales
 * and both themes: an axe scan against WCAG 2.2 A and AA, then what a person
 * can see and reach (no text cut, spilled or overlapped, and on a phone every
 * control in the page's main region at least 44 by 44).
 *
 * Pages behind a sign-in are not scanned here yet: the browser suite has no
 * signed-in session of its own, and the foundation browser checks reach only
 * the public pages. They join this list once a test session exists.
 */
const ROUTES = [
  { name: 'watches', route: '/watches' },
  { name: 'about', route: '/about' },
] as const;

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

for (const { locale, theme } of PREFERENCES) {
  for (const { name, route } of ROUTES) {
    test.describe(`${name} in ${locale} ${theme}`, () => {
      test.beforeEach(async ({ page, context, baseURL }) => {
        await chooseTheme(context, baseURL!, theme);
        await openAtRest(page, localePath(locale, route));
      });

      test('has no axe violations', async ({ page }) => {
        const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
        await test.info().attach('axe', { body: JSON.stringify(results.violations, null, 2), contentType: 'application/json' });
        expect(results.violations.map(({ id, impact, nodes }) => `${id} (${impact}): ${nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
      });

      test('shows all of its text', async ({ page }) => {
        const breaks = await textBreaks(page);
        expect(breaks, describeBreaks(breaks)).toEqual([]);
      });

      test('gives every control a full touch target on a phone', async ({ page }) => {
        test.skip((page.viewportSize()?.width ?? 0) > PHONE_WIDTH, 'touch targets are a phone measurement');
        expect(await undersizedTargets(page)).toEqual([]);
      });
    });
  }
}
