import { test, expect } from '@playwright/test';

/**
 * A press answers at once and the same way for every flat pressable: a rail
 * destination row sinks to 97% on the strong ease-out with no shading and no tap
 * flash, and springs back on release. With reduced motion it does not scale.
 */

test.skip(({ isMobile }) => isMobile, 'Pressed and held with a mouse');

test('a rail destination row presses to 97% with no shading and no tap flash', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/watches');
  const toggle = page.locator('.bt-shell-rail .bt-destination-foot').first();
  await expect(toggle).toBeVisible();
  const look = () => toggle.evaluate(button => {
    const style = getComputedStyle(button);
    return { transform: style.transform, background: style.backgroundColor, tap: style.getPropertyValue('-webkit-tap-highlight-color') };
  });
  const still = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const resting = await look();
  expect(resting.transform).toBe('none');
  expect(resting.tap).toBe('rgba(0, 0, 0, 0)');
  const box = (await toggle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // The hover fill fades in; it is read once it has settled, not part way.
  await toggle.evaluate(button => Promise.all(button.getAnimations().map(animation => animation.finished)));
  const hovered = await look();
  await page.mouse.down();
  try {
    if (still) {
      await page.waitForTimeout(300);
      expect((await look()).transform).toBe('none');
    } else {
      await expect.poll(async () => (await look()).transform).toBe('matrix(0.97, 0, 0, 0.97, 0, 0)');
    }
    // The press itself shades nothing: the button keeps its hovered fill.
    expect((await look()).background).toBe(hovered.background);
  } finally {
    // Off the row before letting go, so the press opens no page.
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
  await expect.poll(async () => (await look()).transform).toBe('none');
});
