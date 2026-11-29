import { expect, test, type CDPSession } from '@playwright/test';
import { backToWatches, leaveAt, openWatches, pageTitle, pressAtRest, watchCards } from './place';

/**
 * The back press from a watch to the list lays the page out a few dozen times, never
 * once per card. The return memory sets the place again frame by frame while the list
 * draws; a step that measured each card as it arrived, or that wrote the place while
 * the browser still owed a layout, would lay the page out once per card and hold the
 * press. Chromium counts its layout passes (the DevTools protocol's
 * Performance.getMetrics, LayoutCount), so the press is checked by count, not by time,
 * which a busy machine stretches. Chromium only, as the protocol is Chromium's.
 */

async function layoutPasses(cdp: CDPSession) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  return metrics.find((metric) => metric.name === 'LayoutCount')?.value ?? Number.NaN;
}

test('the back press to the watches list lays the page out a few dozen times, not once per card', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the layout passes are counted through Chromium\'s DevTools protocol');
  await openWatches(page);
  const cards = await watchCards(page).count();
  await leaveAt(page, watchCards(page).nth(Math.min(cards - 1, 10)));
  await pressAtRest(page, watchCards(page).nth(Math.min(cards - 1, 10)));
  await expect(pageTitle(page)).toBeVisible();
  const back = backToWatches(page);
  await expect(back).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const before = await layoutPasses(cdp);
  await pressAtRest(page, back);
  await expect(page).toHaveURL(/\/en\/watches$/);
  await expect(watchCards(page)).toHaveCount(cards);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const passes = (await layoutPasses(cdp)) - before;
  test.info().annotations.push({ type: 'layout passes', description: `${passes} for ${cards} cards` });
  expect(passes).toBeLessThan(Math.max(80, cards));
});
