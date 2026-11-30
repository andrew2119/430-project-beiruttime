import { expect, test, type Page } from '@playwright/test';
import { readFocusIndicator } from '../helpers/focus-indicator';

/**
 * Focus the site moves itself draws no ring; focus a person moves with the
 * keyboard always does. After a page change the shell moves focus to the new
 * page (tabindex -1) so a screen reader announces it. A browser counts focus
 * moved by script after a key press as keyboard focus, so without the rule in
 * styles/base.css the shared ring would outline the whole page.
 */

/** The content frame always carries tabindex -1 and the shell gives the page's
 *  heading the same, so the focus the site moved is whichever of the two holds it. */
const SITE_FOCUS = 'main h1[tabindex="-1"]:focus, main#main-content[tabindex="-1"]:focus';

async function open(page: Page, baseURL: string | undefined, path: string) {
  await page.context().addCookies([{ name: 'bt-theme', value: 'light', url: baseURL! }]);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
}

/** Opens Official care from Watches with the keyboard, the way a keyboard user
 *  follows a navigation link to a new page. */
async function followWithKeyboard(page: Page) {
  await page.locator('a[href="/en/services"]:visible').first().focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/en\/services$/);
}

test('the page the site focuses after a keyboard page change draws no ring', async ({ page, baseURL }) => {
  await open(page, baseURL, '/en/watches');
  await followWithKeyboard(page);
  const focused = page.locator(SITE_FOCUS);
  await expect(focused).toBeFocused();
  const painted = (await focused.evaluate(readFocusIndicator))!;
  expect({ outline: painted.outlineStyle === 'none' || parseFloat(painted.outlineWidth) === 0, rings: painted.rings }, JSON.stringify(painted))
    .toEqual({ outline: true, rings: [] });
});

test('a control reached with Tab after a page change still shows its ring', async ({ page, baseURL }) => {
  await open(page, baseURL, '/en/watches');
  await followWithKeyboard(page);
  // While the new page loads, the frame holds focus and has nothing to Tab to.
  await expect(page.locator('main h1[tabindex="-1"]')).toBeFocused();
  await page.keyboard.press('Tab');
  const reached = await page.evaluate(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active.matches('a[href], button, input, select, textarea, [role=tab], [role=button]');
  });
  expect(reached, 'Tab from the focused page reaches a control').toBe(true);
  // Read the ring once it has finished drawing in, as the shared focus ring spec does.
  await page.evaluate(() => Promise.all((document.activeElement?.getAnimations() ?? []).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined))));
  const painted = (await page.evaluate(readFocusIndicator, undefined))!;
  expect(painted.focusVisible).toBe(true);
  expect(painted.ratio, JSON.stringify(painted)).toBeGreaterThanOrEqual(3);
});

test('a heading or page region focused by script never shows the ring', async ({ page, baseURL }) => {
  await open(page, baseURL, '/en/watches');
  await page.keyboard.press('Tab');
  const painted = await page.evaluate(() => ['h1', 'h2', 'main'].map(tag => {
    const node = document.createElement(tag);
    node.tabIndex = -1;
    node.textContent = 'Focus target';
    document.body.append(node);
    node.focus();
    const style = getComputedStyle(node);
    const result = { tag, focusVisible: node.matches(':focus-visible'), outline: style.outlineStyle };
    node.remove();
    return result;
  }));
  for (const entry of painted) expect(entry.outline, JSON.stringify(entry)).toBe('none');
});
