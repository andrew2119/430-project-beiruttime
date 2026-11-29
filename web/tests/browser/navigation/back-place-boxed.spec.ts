import { expect, test } from '@playwright/test';
import { frameTop } from './place';

/**
 * A page that scrolls a box of its own as well as the frame (a conversation's message
 * list beside its thread list) names that box `data-bt-keep-place="<name>"`, and the
 * return memory keeps the box's place beside the frame's: back to the page, both the
 * frame and the box are where they were left.
 *
 * No page names a kept box yet; the first one to (the inbox's thread view) turns this
 * on. Until then the return memory's own unit test (tests/return-memory.test.ts, "a
 * kept box") holds the contract.
 */

test.fixme('back to a page, its kept box is where it was left beside the frame', async ({ page }) => {
  await page.goto('/en/inbox');
  const box = page.locator('[data-bt-keep-place="messages"]');
  await expect(box).toBeVisible();
  await box.evaluate((element) => { element.scrollTop = 640; });
  const top = await frameTop(page);
  await page.waitForTimeout(300);
  await page.goto('/en/watches');
  await page.goBack();
  await expect.poll(() => box.evaluate((element) => Math.round(element.scrollTop))).toBe(640);
  expect(await frameTop(page)).toBe(top);
});
