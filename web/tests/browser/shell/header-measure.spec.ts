import { expect, test, type Page } from '@playwright/test';
import { finishTimedMotion, settleHeaderFold, TRAY } from '../helpers/header-fold';
import { openWatches, watchCards } from '../navigation/place';

/**
 * The pinned page header measures itself without moving the page under it.
 *
 * The header (shell/sticky-header.tsx) reads its open and its folded height from the
 * layout each time the page changes size. The folded read must not give up the header's
 * reserved room even for one layout: if it did, everything below would sit one fold
 * higher in that layout and come back down in the next. A browser that keeps the
 * reading place answers both moves and they cancel; one that does not leaves the person
 * a fold away from where they were. The Watches list pins its header, and a list that
 * gets one card shorter makes the header measure again.
 */

type Pass = { heights: number[]; below: number[]; tray: number[] };

/** Runs before the page's own code. Every time the pinned header reads its own height
 *  in a measuring pass, notes where the block after the header and the tray were in
 *  that layout. One entry per pass: a pass reads the open card (step 0), then the
 *  folded one (step 1). */
const watchMeasuring = () => {
  const read = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!.get!;
  const probe = { passes: [] as Pass[] };
  let lastStep: string | null = null;
  (window as unknown as { measureLog: typeof probe }).measureLog = probe;
  const blockAfter = (box: HTMLElement) => {
    let el: HTMLElement | null = box;
    while (el && !el.nextElementSibling && !el.classList.contains('pg-tray')) el = el.parentElement;
    return (el?.nextElementSibling as HTMLElement | null) ?? null;
  };
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      const height = read.call(this) as number;
      const box = this as HTMLElement;
      const step = box.hasAttribute('data-sx-root') ? box.getAttribute('data-sx-measuring') : null;
      const tray = step === null ? null : box.closest<HTMLElement>('.pg-tray');
      const after = tray ? blockAfter(box) : null;
      if (tray && after) {
        if (probe.passes.length === 0 || (step === '0' && lastStep !== '0')) probe.passes.push({ heights: [], below: [], tray: [] });
        lastStep = step;
        const pass = probe.passes[probe.passes.length - 1];
        pass.heights.push(height);
        pass.below.push(Math.round((after.getBoundingClientRect().top - tray.getBoundingClientRect().top + tray.scrollTop) * 100) / 100);
        pass.tray.push(tray.scrollTop);
      }
      return height;
    },
  });
};

const passes = (page: Page) => page.evaluate(() => (window as unknown as { measureLog: { passes: Pass[] } }).measureLog.passes);
const forget = (page: Page) => page.evaluate(() => { (window as unknown as { measureLog: { passes: Pass[] } }).measureLog.passes = []; });
const trayAt = (page: Page) => page.locator(TRAY).evaluate((el) => ({ top: el.scrollTop, foot: el.scrollHeight - el.clientHeight }));
const root = (page: Page) => page.locator(`${TRAY}[data-sx-on="B"] [data-sx-root="B"]`);

async function openPinned(page: Page) {
  await page.addInitScript(watchMeasuring);
  await openWatches(page);
  await page.evaluate(() => document.fonts.ready);
  await finishTimedMotion(page);
  await expect(root(page), 'the header pins on this page').toHaveCount(1);
}

async function scrollTray(page: Page, to: 'foot' | 'middle') {
  await page.locator(TRAY).evaluate((el, to) => {
    const foot = el.scrollHeight - el.clientHeight;
    el.scrollTop = to === 'foot' ? foot : Math.round(foot / 2);
  }, to);
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/** Takes the last card off the list, then waits for the header to measure again and rest. */
async function shorten(page: Page) {
  await forget(page);
  const before = await watchCards(page).count();
  await watchCards(page).last().evaluate((card) => (card.closest('li') ?? card).remove());
  await expect(watchCards(page)).toHaveCount(before - 1);
  let seen = -1;
  await expect.poll(async () => {
    const count = (await passes(page)).length;
    const still = count > 0 && count === seen;
    seen = count;
    return still;
  }, { message: 'the header measures again, then rests', intervals: [250] }).toBe(true);
  return passes(page);
}

const expectStill = (measured: Pass[]) => {
  for (const pass of measured) {
    expect(new Set(pass.heights).size, `the heights read in one pass: ${pass.heights.join(', ')}`).toBeGreaterThan(1);
    expect(pass.below, 'the block after the header, at each of its height reads').toEqual(pass.below.map(() => pass.below[0]));
    expect(pass.tray, 'the tray, at each of the header\'s height reads').toEqual(pass.tray.map(() => pass.tray[0]));
  }
};

test('the page below the pinned header stays where it is at every height the header reads of itself', async ({ page }) => {
  await openPinned(page);
  await scrollTray(page, 'middle');
  expectStill(await shorten(page));
});

for (const extra of [0.4, 0.6]) {
  test(`a header ${extra}px above a whole pixel keeps the page still while measuring`, async ({ page }) => {
    await openPinned(page);
    await root(page).evaluate((el, padding) => { (el as HTMLElement).style.paddingBlockEnd = `${padding}px`; }, extra);
    await scrollTray(page, 'middle');
    expectStill(await shorten(page));
  });
}

test('a fractional header rests on a whole pixel without moving the reading place', async ({ page }) => {
  await openPinned(page);
  const expected = await root(page).evaluate((el) => {
    const natural = el.getBoundingClientRect().height;
    (el as HTMLElement).style.paddingBlockEnd = '0.5px';
    // A style change alone is not observed: a part added inside asks for a measure.
    const marker = document.createElement('span');
    marker.hidden = true;
    (el.querySelector('.bt-header-zone') ?? el).append(marker);
    return Math.round(natural + 0.5);
  });
  await expect.poll(async () => (await passes(page)).length).toBeGreaterThan(0);
  await expect.poll(() => root(page).evaluate((el) => parseFloat((el as HTMLElement).style.minBlockSize)), {
    message: 'the header reserves its whole-pixel height, not the fractional box',
  }).toBe(expected);
  await scrollTray(page, 'middle');
  const before = await trayAt(page);
  await shorten(page);
  expect((await trayAt(page)).top, 'resting on the whole pixel does not move the reading place').toBe(before.top);
  expect(await root(page).evaluate((el) => el.getBoundingClientRect().height)).toBe(expected);
});

test('at the foot of a page, a measure leaves the tray at the foot', async ({ page }) => {
  await openPinned(page);
  // A browser that does not keep the reading place, so nothing hides a move of the page.
  await page.addStyleTag({ content: `${TRAY}, ${TRAY} * { overflow-anchor: none !important; }` });
  await scrollTray(page, 'foot');
  const before = await trayAt(page);
  expect(before.foot).toBeGreaterThan(0);
  expect(before.top, 'the tray starts at the foot').toBe(before.foot);
  await shorten(page);
  const after = await trayAt(page);
  expect(after.foot).toBeLessThan(before.foot);
  expect(after.top, 'the tray rests at the foot of the shorter page').toBe(after.foot);
});

/** A page that loses its scroll room under the folded header opens the header again:
 *  a tray with nothing to scroll has no scroll timeline, so the browser would hold the
 *  fold where it last was, its folded rows out of reach. The test holds the room itself
 *  with extra end room under the list, then takes it away. */
test('a page that loses its scroll room under the folded header opens the header again', async ({ page }) => {
  await openPinned(page);
  await page.addStyleTag({ content: `${TRAY}[data-test-room]::after { content: ""; display: block; block-size: 480px; }` });
  const view = page.viewportSize()!;
  const over = (await trayAt(page)).foot;
  await page.setViewportSize({ width: view.width, height: view.height + Math.max(0, over) });
  await expect.poll(async () => (await trayAt(page)).foot, { message: 'the whole page fits the taller window' }).toBe(0);
  await settleHeaderFold(page);

  await page.locator(TRAY).evaluate((el) => el.setAttribute('data-test-room', ''));
  await scrollTray(page, 'foot');
  const reach = await root(page).evaluate((el) => parseFloat(el.style.getPropertyValue('--sx-reach')) || 0);
  expect(reach, 'the header has a real fold').toBeGreaterThan(1);
  expect((await trayAt(page)).top).toBeGreaterThan(reach);
  await settleHeaderFold(page);
  await expect(root(page), 'the header is folded at the page\'s foot').toHaveAttribute('data-sx-c', '');

  await page.locator(TRAY).evaluate((el) => el.removeAttribute('data-test-room'));
  await expect.poll(async () => (await trayAt(page)).foot, { message: 'the page has nothing left to scroll' }).toBe(0);
  await settleHeaderFold(page);
  await expect(root(page), 'the folded rows are back').not.toHaveAttribute('data-sx-c', '');
});
