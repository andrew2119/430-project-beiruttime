import { test, expect } from '@playwright/test';

/**
 * Every destination carries its own icon motion; the current one shows the halo behind it,
 * hovering never replays the motion, and reduced motion keeps every glyph still.
 */

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/watches');
});

test('every rail row names its motion and only the current row shows the halo', async ({ page }) => {
  const icons = page.locator('.bt-shell-rail .bt-shell-navigation .bt-nav-icon');
  const motions = await icons.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-motion')));
  for (const motion of motions) expect(motion).toBeTruthy();
  const halos = await icons.evaluateAll(nodes => nodes.map(node => ({
    active: node.hasAttribute('data-active'),
    halo: Number(getComputedStyle(node, '::before').opacity),
  })));
  expect(halos.filter(icon => icon.active)).toHaveLength(1);
  for (const icon of halos) expect(icon.halo).toBe(icon.active ? 1 : 0);
});

test('hovering a row changes its colour and never replays the icon motion', async ({ page, isMobile }) => {
  test.skip(isMobile, 'touch has no hover');
  const row = page.locator('.bt-shell-rail .bt-shell-navigation .bt-destination:not([aria-current])').first();
  const resting = await row.evaluate(node => getComputedStyle(node).backgroundColor);
  await row.hover();
  await expect.poll(() => row.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(resting);
  const animations = await row.locator('.bt-nav-glyph').evaluate(node => node.getAnimations().length);
  expect(animations).toBe(0);
});

test('footer and dock icons never draw the halo', async ({ page }) => {
  const footer = await page.locator('.bt-shell-rail .bt-shell-profile .bt-nav-icon').evaluateAll(nodes => nodes.map(node => getComputedStyle(node, '::before').display === 'none' || Number(getComputedStyle(node, '::before').opacity) === 0));
  for (const hidden of footer) expect(hidden).toBe(true);
});

test.describe('reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });
  test('pressing a destination keeps the glyph still', async ({ page }) => {
    const row = page.locator('.bt-shell-rail').getByRole('link', { name: 'Our perspective', exact: true });
    await row.click();
    await expect(page).toHaveURL(/\/en\/about$/);
    const running = await page.locator('.bt-shell-rail .bt-nav-glyph').evaluateAll(nodes => nodes.flatMap(node => node.getAnimations()).filter(animation => animation.playState === 'running').length);
    expect(running).toBe(0);
  });
});
