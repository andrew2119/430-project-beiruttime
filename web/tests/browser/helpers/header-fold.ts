import { expect, type Page, type PageScreenshotOptions } from '@playwright/test';

/**
 * Screenshots of a scrolled page under the pinned page header.
 *
 * The pinned header (shell/sticky-header.tsx, styles/sticky.css) folds as the
 * main tray scrolls: its progress `--sx-p` runs on the tray's scroll timeline,
 * and once the tray has scrolled the whole fold the script hides the folded rows
 * (`data-sx-c`). A scroll-driven animation's end time is a percentage, not a
 * finite number, so Playwright's `animations: 'disabled'` takes it for an
 * infinite one and cancels it for the shot: the header snaps back to its open
 * height while the folded rows stay hidden, a blank band that never shows on the
 * real page. A scrolled page is therefore shot with animations allowed, once the
 * fold has reached the state its scroll position gives it. An unscrolled page may
 * keep `animations: 'disabled'`: at the top the cancelled fold is the open header.
 */

/** The shell's main tray, the scroller the pinned header folds against. */
export const TRAY = '#main-content.pg-tray';

/** Waits until every ready pinned header's fold is the one the tray's scroll
 *  position gives it: its progress is the scroll over the fold's reach (only open
 *  or folded under reduced motion), its folded rows are hidden exactly when it is
 *  fully folded, and its rest and under flags match the scroll. A page with no
 *  pinned header passes at once. */
export async function settleHeaderFold(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate((tray) => {
          const scroller = document.querySelector<HTMLElement>(tray);
          if (!scroller) return [];
          const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
          const scrollTop = scroller.scrollTop;
          const top = Math.max(0, scrollTop);
          return [...scroller.querySelectorAll<HTMLElement>('[data-sx-root="B"][data-sx-ready]')].flatMap((root) => {
            const wrap = root.matches('.hx-wrap') ? root : root.querySelector<HTMLElement>('.hx-wrap');
            if (!wrap) return [];
            const reach = parseFloat(root.style.getPropertyValue('--sx-reach')) || 1;
            const p = parseFloat(getComputedStyle(wrap).getPropertyValue('--sx-p')) || 0;
            const state = {
              rest: root.hasAttribute('data-sx-rest') === (scrollTop === 0),
              under: root.hasAttribute('data-sx-under') === top > 0.5,
              // A fold of at most a pixel draws no band, and the script and the
              // scroll timeline round it differently, so only a real fold is read.
              progress: reach <= 1 || Math.abs(p - (reduce ? (top >= reach ? 1 : 0) : Math.min(1, top / reach))) <= 0.01,
              folded: reach <= 1 || root.hasAttribute('data-sx-c') === top >= reach,
            };
            const off = Object.entries(state).filter(([, ok]) => !ok).map(([name]) => name);
            return off.length ? [`${off.join(', ')} at scroll ${Math.round(top)} (p ${p}, reach ${reach})`] : [];
          });
        }, TRAY),
      { message: "the pinned header's fold matches the tray's scroll" },
    )
    .toEqual([]);
}

/** Waits for every finite time-based motion on the page to end. Scroll-driven
 *  motion never ends, so it is left out. */
export async function finishTimedMotion(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.timeline instanceof DocumentTimeline && animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

/** A screenshot of a scrolled page: animations allowed, taken once every finite
 *  time-based motion has ended (what `'disabled'` fast-forwarded) and the
 *  header's fold is settled. */
export async function scrolledScreenshot(page: Page, options: Omit<PageScreenshotOptions, 'animations'> = {}) {
  await finishTimedMotion(page);
  await settleHeaderFold(page);
  return page.screenshot({ ...options, animations: 'allow' });
}
