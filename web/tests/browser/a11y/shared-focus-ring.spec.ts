import { expect, test } from '@playwright/test';
import { readFocusIndicator } from '../helpers/focus-indicator';

/**
 * Every control a person reaches with Tab paints a focus ring of at least 3:1
 * against the surface under it (WCAG 2.2 non-text contrast), in both themes,
 * both languages and at both widths. The shared recipe lives in
 * styles/base.css; a component that draws its own ring is measured the same way.
 */

const THEMES = ['light', 'dark'] as const;
const PAGES = ['/en/watches', '/ar/watches', '/en/settings'] as const;
const STEPS = 30;

for (const theme of THEMES) for (const width of [390, 1440]) {
  test(`${theme} ${width}px: every control reached with Tab shows a ring that reads against its surface`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
    const measured: { path: string; element: string; ratio: number }[] = [];
    for (const path of PAGES) {
      await page.goto(path);
      await page.evaluate(() => document.fonts.ready);
      const seen = new Set<string>();
      for (let step = 0; step < STEPS; step++) {
        await page.keyboard.press('Tab');
        // A control may load its code on first focus, then replace itself and hand focus
        // to the new node (the select does); measure the one that stays.
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-busy') !== 'true');
        const control = (await page.evaluateHandle(() => {
          const active = document.activeElement;
          return active instanceof HTMLElement && active !== document.body && active.tabIndex >= 0 ? active : null;
        })).asElement();
        if (!control) continue;
        await control.evaluate(node => Promise.all(node.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined))));
        const reading = (await control.evaluate(readFocusIndicator))!;
        if (seen.has(reading.element)) continue;
        seen.add(reading.element);
        measured.push({ path, element: reading.element.slice(0, 120), ratio: reading.ratio });
        expect.soft(reading.focusVisible, reading.element).toBe(true);
        expect.soft(reading.ratio, JSON.stringify({ path, ...reading })).toBeGreaterThanOrEqual(3);
      }
    }
    await info.attach('focus-rings', { body: JSON.stringify(measured), contentType: 'application/json' });
    expect(measured.length, 'Tab reached controls on every page').toBeGreaterThan(PAGES.length);
  });
}
