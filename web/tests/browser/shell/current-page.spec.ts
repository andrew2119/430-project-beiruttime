import { test, expect, type Locator } from '@playwright/test';

/**
 * At 1440x900 only the current page is filled in the sidebar: a pointed-at row
 * stays visibly fainter and draws no icon halo, and the two footer destinations
 * show their own current state.
 */

const fill = (locator: Locator) => locator.evaluate(node => getComputedStyle(node).backgroundColor);
const CLEAR = 'rgba(0, 0, 0, 0)';
/** Waits out a colour transition, so a half-way colour is never compared. */
const settled = (locator: Locator) => locator.evaluate(async node => { await Promise.all(node.getAnimations().map(animation => animation.finished)); });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test('pointing at another row never makes a second current row', async ({ page, isMobile }) => {
  test.skip(isMobile, 'touch has no hover');
  await page.goto('/en/watches');
  const rows = page.locator('.bt-shell-rail .bt-shell-navigation .bt-destination');
  const current = page.locator('.bt-shell-rail .bt-shell-navigation .bt-destination[aria-current="page"]');
  await expect(current).toHaveCount(1);
  const other = rows.and(page.locator(':not([aria-current])')).first();
  const resting = await fill(other);
  const filled = await fill(current);
  await other.hover();
  await expect.poll(() => fill(other)).not.toBe(resting);
  await settled(other);
  expect(await fill(other)).not.toBe(filled);
  expect(await other.locator('.bt-nav-icon').evaluate(node => getComputedStyle(node, '::before').opacity)).toBe('0');
  await current.hover();
  await settled(current);
  expect(await fill(current)).toBe(filled);
});

test('on a phone, a page with no shortcut fills More and marks no shortcut', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/en/settings');
  const dock = page.locator('.bt-shell-dock');
  await expect(dock.locator('[aria-current="page"]')).toHaveCount(0);
  await expect.poll(() => fill(dock.locator('.bt-shell-dock-menu'))).not.toBe(CLEAR);
});

for (const [path, selector] of [
  ['/en/settings', '.bt-profile-identity .bt-profile-action[aria-current="page"]'],
  ['/en/account', '.bt-destination-foot[aria-current="page"]'],
  ['/en/account/security', '.bt-destination-foot[aria-current="page"]'],
] as const) {
  test(`${path} marks its footer destination and no sidebar row`, async ({ page }) => {
    await page.goto(path);
    const mark = page.locator(`.bt-shell-rail ${selector}`);
    await expect(mark).toHaveCount(1);
    await expect.poll(() => fill(mark)).not.toBe(CLEAR);
    await expect(page.locator('.bt-shell-rail .bt-shell-navigation [aria-current="page"]')).toHaveCount(0);
  });
}
