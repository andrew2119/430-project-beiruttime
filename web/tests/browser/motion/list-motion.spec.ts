import { test, expect, type Page } from '@playwright/test';

/**
 * Live rows on the component board: a row a click adds rises and fades in at
 * the picture step on the soft curve, a removed row keeps its place for one
 * fade on the fast step, and the rows that move travel at the pop-up step on
 * the settle curve. Settled rows carry no transform. Under reduced motion rows
 * land, leave and move at once: no hold and no travel.
 */

type Seen = { flag: string; animation: string; duration: string; easing: string };
declare global {
  interface Window { __rows?: Seen[] }
}

const BOARD = '/internal/components';
const LIVE = '#data-preview > .bt-board-stack';
const reduced = (page: Page) => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);

/** Records each row's pacing the moment it is flagged to enter, leave or move. */
async function watchRows(page: Page) {
  await page.evaluate(() => {
    window.__rows = [];
    new MutationObserver(records => {
      for (const record of records) {
        const node = record.target as HTMLElement;
        const flag = record.attributeName!;
        if (!node.classList.contains('bt-row-motion') || !node.hasAttribute(flag)) continue;
        const style = getComputedStyle(node);
        window.__rows!.push({ flag, animation: style.animationName, duration: flag === 'data-enter' ? style.animationDuration : style.transitionDuration, easing: flag === 'data-enter' ? style.animationTimingFunction : style.transitionTimingFunction });
      }
    }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-enter', 'data-exit', 'data-reorder'] });
  });
}

const seen = (page: Page) => page.evaluate(() => window.__rows ?? []);
const rows = (page: Page) => page.locator(`${LIVE} .bt-row-motion`);
const settled = (page: Page) => rows(page).evaluateAll(nodes => Promise.all(nodes.flatMap(node => node.getAnimations()).map(animation => animation.finished.catch(() => undefined))).then(() => nodes.map(node => getComputedStyle(node).transform)));

test.beforeEach(async ({ page }) => {
  await page.goto(BOARD);
  await expect(page.locator('section[data-component="list"]')).toBeVisible();
  await watchRows(page);
});

test('an added row rises in, a removed row fades in place and the rest travel', async ({ page }) => {
  const still = await reduced(page);
  const live = page.locator(LIVE);
  await live.getByRole('button', { name: 'Add a live row', exact: true }).click();
  await expect(rows(page)).toHaveCount(2);
  await live.getByRole('button', { name: 'Remove first row', exact: true }).click();
  await expect(rows(page)).toHaveCount(1);
  await live.getByRole('button', { name: 'Add a live row', exact: true }).click();
  await live.getByRole('button', { name: 'Reverse rows', exact: true }).click();
  const records = await seen(page);
  if (still) {
    expect(records, 'reduced motion flags no row').toEqual([]);
  } else {
    const enter = records.find(record => record.flag === 'data-enter')!;
    expect(enter.animation).toBe('bt-row-in');
    expect(Number.parseFloat(enter.duration)).toBeCloseTo(0.18, 3);
    expect(enter.easing).toBe('cubic-bezier(0, 0, 0.2, 1)');
    const exit = records.find(record => record.flag === 'data-exit')!;
    expect(exit.duration.split(',').map(Number.parseFloat)).toContain(0.15);
    const move = records.find(record => record.flag === 'data-reorder')!;
    expect(move.duration.split(',').map(Number.parseFloat)[0]).toBeCloseTo(0.2, 3);
    expect(move.easing).toContain('cubic-bezier(0.17, 0.03, 0.04, 1.02)');
  }
  for (const transform of await settled(page)) expect(transform).toBe('none');
});
