import { expect, type Page } from '@playwright/test';
import { shot } from '../visual/shot';

/**
 * The same page at a phone's width: nothing runs off the side, and its picture.
 * The window is tall so a page that scrolls inside the frame is pictured whole,
 * and the earlier size returns for the steps that follow.
 */
export async function phoneShot(page: Page, name: string) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 1600 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    { message: 'nothing runs off the side of a phone' }).toBe(true);
  await shot(page, `${name}-390`, { fullPage: true });
  await page.setViewportSize(before);
}
