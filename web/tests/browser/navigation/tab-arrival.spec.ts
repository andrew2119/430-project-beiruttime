import { expect, test, type Page } from '@playwright/test';
import { finishTimedMotion, TRAY } from '../helpers/header-fold';

/**
 * Every tab of a tabbed page arrives like its siblings. The quotes desk's three pages
 * (offers, brand quotes, repair quotes) share one header whose tabs are links: a press moves
 * within the section, so the header stays still (its own entrance is finished on the
 * spot), the tabs' highlight slides to the new tab on transform alone, and the page
 * below the header comes in with the same short fade on every tab. On a desktop and on
 * a phone. The header and its tabs draw before sign-in, so no session is needed.
 */

const TABS = ['offers', 'brand-quotes', 'repair-quotes'] as const;

/** Notes, from the press on, every animation that starts in the frame: where it plays
 *  (in the header card, or below it), its name and its length. */
async function recordMotion(page: Page) {
  await page.evaluate((tray) => {
    const seen: { where: 'header' | 'page'; name: string; length: number }[] = [];
    (window as unknown as { motionLog: typeof seen }).motionLog = seen;
    const known = new WeakSet<Animation>();
    const sweep = () => {
      for (const animation of document.querySelector(tray)?.getAnimations({ subtree: true }) ?? []) {
        if (known.has(animation) || !(animation.timeline instanceof DocumentTimeline)) continue;
        known.add(animation);
        const target = (animation.effect as KeyframeEffect | null)?.target;
        if (!(target instanceof Element) || target.closest('.bt-header-tabs')) continue;
        seen.push({
          where: target.closest('.bt-header-panel') ? 'header' : 'page',
          name: animation instanceof CSSAnimation ? animation.animationName : animation.id || 'scripted',
          length: Number(animation.effect?.getTiming().duration) || 0,
        });
      }
      if ((window as unknown as { motionLog: unknown }).motionLog === seen) requestAnimationFrame(sweep);
    };
    requestAnimationFrame(sweep);
  }, TRAY);
}
const motion = (page: Page) => page.evaluate(() => (window as unknown as { motionLog: { where: string; name: string; length: number }[] }).motionLog);

/** The highlight's start cap: where it sits, by transform and by layout box. */
const pane = (page: Page) => page.locator('.bt-header-tabs[data-look="pane"] .bt-header-pane-cap[data-end="start"]').first().evaluate((cap) => ({
  transform: getComputedStyle(cap).transform,
  left: (cap as HTMLElement).offsetLeft,
  width: (cap as HTMLElement).offsetWidth,
}));

for (const [size, use] of [
  ['on a desktop', { viewport: { width: 1440, height: 900 } }],
  ['on a phone', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }],
] as const) {
  test.describe(size, () => {
    test.use(use);

    test('every tab arrives with the same short fade below a still header, the highlight gliding on transform', async ({ page }) => {
      await page.goto(`/en/${TABS[0]}`);
      const tabs = page.locator('.bt-header-tabs').first();
      await expect(tabs.getByRole('link')).toHaveCount(TABS.length);
      await finishTimedMotion(page);
      const fades: string[] = [];
      for (const next of [...TABS.slice(1), TABS[0]]) {
        const before = await pane(page);
        await recordMotion(page);
        await tabs.locator(`a[href="/en/${next}"]`).click();
        await expect(page).toHaveURL(new RegExp(`/en/${next}$`));
        await expect(tabs.locator(`a[href="/en/${next}"]`)).toHaveAttribute('aria-current', 'page');
        await finishTimedMotion(page);
        const after = await pane(page);
        expect(after.transform, `the highlight moved to ${next}`).not.toBe(before.transform);
        expect({ left: after.left, width: after.width }, 'the highlight moves on transform, not on its layout box').toEqual({ left: before.left, width: before.width });
        const seen = await motion(page);
        expect(seen.filter((entry) => entry.where === 'header'), 'the header stays still on a move within its section').toEqual([]);
        expect(await page.evaluate(() => document.documentElement.dataset.arrival ?? null), 'the move is no return').not.toBe('return');
        expect(await page.locator('[data-bt-return]').count(), 'nothing fades in as a return').toBe(0);
        const below = seen.filter((entry) => entry.where === 'page');
        expect(below.every((entry) => entry.length > 0 && entry.length <= 300), `${next}: the page's arrival is short`).toBe(true);
        fades.push(JSON.stringify([...new Set(below.map((entry) => `${entry.name} ${entry.length}`))].sort()));
      }
      expect(new Set(fades).size, `every tab arrives like its siblings: ${fades.join(' | ')}`).toBe(1);
    });
  });
}
