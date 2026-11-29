import { expect, test } from '@playwright/test';
import { backToWatches, frameTop, leaveAt, openWatches, pageTitle, placeOf, pressAtRest, watchCards } from './place';

/**
 * Going back lands where the page was left. The site scrolls inside the content frame,
 * so the return memory (shell/foundation/return-memory.tsx) sets the frame's place again
 * on the browser's Back and Forward and through a page header's back control, and a
 * newly opened page starts at the top. The back control steps back through history when
 * the entry before is its destination, and otherwise opens the destination's last-used
 * address (filters included) at the place it was left. The same specs run on every
 * desktop and phone project.
 */

for (const locale of ['en', 'ar'] as const) {
  test(`${locale}: the back control returns to the watches list at the card left, by history back`, async ({ page }) => {
    await openWatches(page, '', locale);
    const card = watchCards(page).nth(8);
    const left = await leaveAt(page, card);
    expect(left).toBeGreaterThan(300);
    const place = await placeOf(card);
    const name = (await card.locator('h3').textContent())!.trim();

    await pressAtRest(page, card);
    await expect(pageTitle(page)).toHaveText(name);
    expect(await frameTop(page), 'a newly opened page starts at the top').toBe(0);

    await pressAtRest(page, backToWatches(page, locale));
    await expect(page).toHaveURL(new RegExp(`/${locale}/watches$`));
    await expect.poll(() => frameTop(page)).toBe(left);
    await expect.poll(async () => Math.abs((await placeOf(watchCards(page).nth(8))) - place)).toBeLessThanOrEqual(1);
    // History back, not a new entry: Forward still leads to the watch, at its top.
    await page.goForward();
    await expect(pageTitle(page)).toHaveText(name);
    await expect.poll(() => frameTop(page)).toBe(0);
  });
}

test('the browser\'s Back and Forward land each page where it was left', async ({ page }) => {
  await openWatches(page);
  const listTop = await leaveAt(page, watchCards(page).nth(6));
  await pressAtRest(page, watchCards(page).nth(6));
  await expect(pageTitle(page)).toBeVisible();
  expect(await frameTop(page)).toBe(0);
  const similar = page.getByRole('region', { name: /similar/i }).getByRole('link').first();
  const watchTop = await leaveAt(page, similar);

  await pressAtRest(page, similar);
  await expect(pageTitle(page)).toBeVisible();
  await page.goBack();
  await expect.poll(() => frameTop(page)).toBe(watchTop);
  await page.goBack();
  await expect(page).toHaveURL(/\/en\/watches$/);
  await expect.poll(() => frameTop(page)).toBe(listTop);

  await page.goForward();
  await expect.poll(() => frameTop(page)).toBe(watchTop);
  await page.goForward();
  await expect.poll(() => frameTop(page)).toBe(0);
});

test('otherwise the back control opens the list at the filters and place it was left at', async ({ page }) => {
  await openWatches(page, '?sale_mode=fixed');
  const left = await leaveAt(page, watchCards(page).nth(6));
  await pressAtRest(page, watchCards(page).nth(6));
  const similar = page.getByRole('region', { name: /similar/i }).getByRole('link').first();
  await pressAtRest(page, similar);
  await expect(pageTitle(page)).toBeVisible();

  // The entry before is another watch, not the list: the control opens the list anew.
  await pressAtRest(page, backToWatches(page));
  await expect(page).toHaveURL(/\/en\/watches\?sale_mode=fixed$/);
  await expect.poll(() => frameTop(page)).toBe(left);
});

test('a watch opened from outside goes back to the list at its top', async ({ page }) => {
  await openWatches(page);
  const href = (await watchCards(page).nth(3).getAttribute('href'))!;
  await page.goto(href);
  await pressAtRest(page, backToWatches(page));
  await expect(page).toHaveURL(/\/en\/watches$/);
  await expect(watchCards(page).first()).toBeVisible();
  expect(await frameTop(page)).toBe(0);
});

test('a reload starts at the top: places live in memory only', async ({ page }) => {
  await openWatches(page);
  await leaveAt(page, watchCards(page).nth(8));
  await page.reload();
  await expect(watchCards(page).first()).toBeVisible();
  expect(await frameTop(page)).toBe(0);
});
