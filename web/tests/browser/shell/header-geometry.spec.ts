import { expect, test, type Page } from '@playwright/test';
import { chooseTheme, REVIEW_ENVIRONMENTS } from '../fixtures/worst-case';
import { finishTimedMotion, settleHeaderFold, TRAY } from '../helpers/header-fold';
import { stockWatches } from '../navigation/place';

/**
 * The page header's measures, read off the drawn page at rest: the card's padding is
 * 20 by 24 (16 by 16 on a phone), the title is set at 24 (20 on a phone), the tab row is
 * 40 tall (52 on a phone, where each tab keeps the 44 touch height inside the pane's 4
 * padding), and every tabbed header draws one look of tabs, the pane. A desktop reads the
 * offers desk, whose tabs stay in its header; settings shows its tabs on a phone only. Scrolling folds the
 * card on its own progress without laying the page out again, and the open card's
 * measures come back at the top. In each locale and theme.
 */

const SIZES = [
  ['on a desktop', { viewport: { width: 1440, height: 900 } }, { block: 20, inline: 24, title: 24, row: 40, path: 'offers' }],
  ['on a phone', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }, { block: 16, inline: 16, title: 20, row: 52, path: 'settings' }],
] as const;

const measures = (page: Page) => page.locator(`${TRAY} .bt-header-panel`).first().evaluate((card) => {
  const style = getComputedStyle(card);
  const title = card.querySelector<HTMLElement>('.bt-header-title')!;
  const tabs = card.querySelector<HTMLElement>('.bt-header-tabs:not(.bt-header-tabs-ruler)');
  return {
    block: [parseFloat(style.paddingTop), parseFloat(style.paddingBottom)],
    inline: [parseFloat(style.paddingLeft), parseFloat(style.paddingRight)],
    title: parseFloat(getComputedStyle(title).fontSize),
    tabs: tabs ? { height: Math.round(tabs.getBoundingClientRect().height), look: tabs.dataset.look ?? null } : null,
  };
});

for (const [size, use, want] of SIZES) {
  test.describe(size, () => {
    test.use(use);
    for (const { locale, theme } of REVIEW_ENVIRONMENTS.locales.flatMap((l) => REVIEW_ENVIRONMENTS.themes.map((t) => ({ locale: l, theme: t })))) {
      test(`${locale} ${theme}: the header's padding, title and tab row`, async ({ page, context, baseURL }) => {
        await chooseTheme(context, baseURL!, theme);
        await page.goto(`/${locale}/${want.path}`);
        await expect(page.locator('.bt-header-tabs').first()).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await finishTimedMotion(page);
        await settleHeaderFold(page);
        const seen = await measures(page);
        // A pinned card at rest tightens nothing; its bottom padding may give room to the tab row.
        expect(seen.block[0], 'the card\'s top padding').toBe(want.block);
        expect(seen.inline, 'the card\'s side padding').toEqual([want.inline, want.inline]);
        expect(seen.title, 'the title\'s size').toBe(want.title);
        expect(seen.tabs, `the tab row: ${want.row} tall, the pane look`).toEqual({ height: want.row, look: 'pane' });
      });
    }

    test('the watches header folds with the scroll and comes back open at the top, with no layout in between', async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'the layout passes are counted through Chromium\'s DevTools protocol');
      await stockWatches(page);
      await page.goto('/en/watches');
      await expect(page.locator('a.discovery-listing-link').nth(8)).toBeVisible();
      await finishTimedMotion(page);
      const open = await measures(page);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Performance.enable');
      const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find((metric) => metric.name === 'LayoutCount')?.value ?? 0;
      const before = await layouts();
      const tray = page.locator(TRAY);
      for (const top of [8, 24, 60, 200]) {
        await tray.evaluate((node, top) => { node.scrollTop = top; }, top);
        await settleHeaderFold(page);
      }
      // The fold runs on its progress: the scroll's few state flags may lay out once each, never once per frame.
      const passes = (await layouts()) - before;
      test.info().annotations.push({ type: 'layout passes while folding', description: String(passes) });
      expect(passes).toBeLessThan(12);
      await tray.evaluate((node) => { node.scrollTop = 0; });
      await settleHeaderFold(page);
      expect(await measures(page), 'the open card\'s measures come back at the top').toEqual(open);
    });
  });
}
