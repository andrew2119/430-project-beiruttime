import { expect, test, type Page } from '@playwright/test';
import { chooseTheme, REVIEW_ENVIRONMENTS } from '../fixtures/worst-case';
import { finishTimedMotion, settleHeaderFold, TRAY } from '../helpers/header-fold';
import { stockWatches } from '../navigation/place';

/**
 * The pinned header's band. Behind a pinned header's card runs a solid strip of the
 * page's paint (`.bt-header-strip`, styles/sticky.css), 48px past the card on each side:
 * wider than the page's gutter, so it ends beyond the tray. The tray's own box cuts the
 * strip, so a click or a focus move that brings a far control into view can never slide
 * the page sideways with nothing to slide it back.
 *
 * Every page that pins its header, in each theme, at 390 wide and on a desktop, at the
 * top and scrolled to its end: the strip spans the tray edge to edge and takes the
 * pointer beside the card, the card stays pinned where it sat, and the page cannot be
 * slid sideways. The header's tabs keep a hidden one-line copy of themselves, the ruler
 * of their fit check, which can be wider than a phone; its zero-size box cuts it.
 */

const PINNED = [
  { path: '/en/watches', tabs: false, ready: (page: Page) => expect(page.locator('a.discovery-listing-link').first()).toBeVisible() },
  // Settings draws its tabs on a phone; a desktop keeps the side index beside the page instead.
  { path: '/en/settings', tabs: true, ready: (page: Page) => expect(page.locator('main h1#page-title')).toBeVisible() },
] as const;

// Short windows, so each page has somewhere to scroll under the pinned card.
const SIZES = [
  ['at 390 wide', { viewport: { width: 390, height: 640 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }],
  ['on a desktop', { viewport: { width: 1440, height: 700 } }],
] as const;

/** What a person meets: where the strip ends against the tray, what the pointer finds
 *  beside the card, where the card sits, and how far the page can be slid sideways. */
const read = (page: Page) => page.locator(TRAY).evaluate((tray) => {
  const zone = tray.querySelector<HTMLElement>('[data-sx-root] .bt-header-zone')!;
  const strip = zone.querySelector<HTMLElement>('.bt-header-strip')!;
  const box = tray.getBoundingClientRect();
  const band = strip.getBoundingClientRect();
  const card = zone.getBoundingClientRect();
  const middle = (card.top + card.bottom) / 2;
  const met = (x: number) => {
    const hit = document.elementFromPoint(x, middle);
    return !!hit && (hit === strip || hit === zone);
  };
  const seen = {
    scrolled: tray.scrollTop,
    bare: { left: Math.max(0, band.left - box.left), right: Math.max(0, box.right - band.right) },
    pointer: { left: met(box.left + 1), right: met(box.right - 1) },
    cardTop: Math.round(card.top - box.top),
    // Only a drawn ruler: settings keeps its tabs for a phone and hides them on a desktop.
    rulers: [...tray.querySelectorAll<HTMLElement>('.bt-header-tabs-rulerbox')].filter((holder) => holder.getClientRects().length > 0).map((holder) => {
      const style = getComputedStyle(holder);
      const size = holder.getBoundingClientRect();
      const ruler = holder.querySelector<HTMLElement>('.bt-header-tabs-ruler');
      return { width: size.width, height: size.height, cuts: style.overflowX !== 'visible' && style.overflowY !== 'visible' && ruler?.offsetParent === holder };
    }),
    wider: tray.scrollWidth - tray.clientWidth,
    pageWider: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
  // The furthest the tray goes sideways when asked outright, and when its far control
  // is brought to the start of the view, as a focus move asks. Every box is put back.
  tray.scrollLeft = tray.scrollWidth;
  const outright = Math.abs(tray.scrollLeft);
  tray.scrollLeft = 0;
  const controls = [...tray.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea')].filter((control) => control.getClientRects().length > 0);
  const rtl = getComputedStyle(tray).direction === 'rtl';
  const far = controls.reduce((a, b) => {
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    return (rtl ? rb.left < ra.left : rb.right > ra.right) ? b : a;
  });
  const held: [Element, number, number][] = [];
  for (let node: Element | null = far; node; node = node.parentElement) held.push([node, node.scrollLeft, node.scrollTop]);
  far.scrollIntoView({ block: 'nearest', inline: 'start', behavior: 'instant' });
  const byControl = Math.abs(tray.scrollLeft);
  for (const [node, left, top] of held) node.scrollTo({ left, top, behavior: 'instant' });
  return { ...seen, slides: { outright, byControl } };
});

function expectHeld(seen: Awaited<ReturnType<typeof read>>, where: string) {
  expect.soft(seen.bare, `${where}: the strip spans the tray from edge to edge`).toEqual({ left: 0, right: 0 });
  expect.soft(seen.pointer, `${where}: beside the card the pointer meets the strip at both edges`).toEqual({ left: true, right: true });
  expect.soft(seen.wider, `${where}: the tray holds nothing wider than itself`).toBe(0);
  expect.soft(seen.slides, `${where}: the tray cannot be slid sideways`).toEqual({ outright: 0, byControl: 0 });
  expect.soft(seen.pageWider, `${where}: the page does not slide sideways`).toBe(0);
  expect.soft(seen.rulers, `${where}: each ruler of the header's tabs sits in a zero-size box that cuts it`)
    .toEqual(seen.rulers.map(() => ({ width: 0, height: 0, cuts: true })));
}

for (const [size, device] of SIZES) {
  test.describe(size, () => {
    test.use(device);
    for (const { path, tabs, ready } of PINNED) for (const theme of REVIEW_ENVIRONMENTS.themes) {
      test(`${path} ${theme}: the strip reaches the tray's edges and the page never slides sideways`, async ({ page, context, baseURL }) => {
        await chooseTheme(context, baseURL!, theme);
        await stockWatches(page);
        await page.goto(path);
        await ready(page);
        await page.evaluate(() => document.fonts.ready);
        await finishTimedMotion(page);
        const tray = page.locator(TRAY);
        await expect(tray, 'the page pins its header').toHaveAttribute('data-sx-on', 'B');
        await expect(tray.locator('[data-sx-root="B"][data-sx-ready]')).toHaveCount(1);

        const top = await read(page);
        expectHeld(top, 'at the top');
        if (tabs && device.viewport.width === 390) expect.soft(top.rulers.length, 'at 390 wide the header\'s tabs draw their ruler').toBeGreaterThan(0);

        await tray.evaluate((node) => { node.scrollTop = node.scrollHeight; });
        await expect(tray.locator('[data-sx-root][data-sx-under]')).toHaveCount(1);
        await settleHeaderFold(page);
        const end = await read(page);
        expect(end.scrolled, 'the page scrolls further than the card sits from the top').toBeGreaterThan(top.cardTop);
        expectHeld(end, 'scrolled to the end');
        expect.soft(end.cardTop, 'the card stays pinned inside the tray').toBeGreaterThanOrEqual(0);
        expect.soft(end.cardTop, 'the card stays pinned no lower than it sat').toBeLessThanOrEqual(top.cardTop);
      });
    }
  });
}
