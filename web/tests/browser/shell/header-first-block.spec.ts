import { expect, test, type Page } from '@playwright/test';
import { finishTimedMotion, TRAY } from '../helpers/header-fold';
import { openWatches, stockWatches, watchCards } from '../navigation/place';

/**
 * The first block under the page header starts below it, whole and unfaded, at rest.
 *
 * The pinned header (shell/sticky-header.tsx) reserves its open height in the page and
 * paints a strip of the page's colour behind its card. If the reserve fell short, or the
 * strip reached past the gap under the card, the header would sit over the top edge of
 * the first card a person reads. Read along that edge (and the pixel row above it, where
 * a card's ring is drawn): no point there may be the header's. Then, a scroll of a
 * fraction of a pixel folds the header by exactly that fraction while the page below
 * moves by it too: the fold changes no layout.
 */

const RING = 1;

/** The header, the first card under it (the first box with an edge of its own along the
 *  top of the block after the header), and each point along its top edge where the
 *  header is what a person meets. */
const readFirstBlock = (page: Page) => page.locator(TRAY).evaluate((tray, ring) => {
  const root = tray.querySelector<HTMLElement>('[data-sx-root="B"][data-sx-ready]') ?? tray.querySelector<HTMLElement>('.bt-page-header');
  if (!root) return null;
  let next = root.nextElementSibling as HTMLElement | null;
  while (next && (next.offsetParent === null || getComputedStyle(next).position === 'absolute')) next = next.nextElementSibling as HTMLElement | null;
  if (!next) return { pinned: root.hasAttribute('data-sx-root'), card: null } as const;
  const top = next.getBoundingClientRect().top;
  const edged = (el: HTMLElement) => {
    const cs = getComputedStyle(el);
    return cs.boxShadow !== 'none' || parseFloat(cs.borderTopWidth) > 0 || cs.backgroundColor !== 'rgba(0, 0, 0, 0)';
  };
  let card: HTMLElement | null = null;
  const queue: HTMLElement[] = [next];
  while (queue.length && !card) {
    const el = queue.shift()!;
    if (el.getBoundingClientRect().top - top > 24) continue;
    if (el.offsetParent !== null && el.offsetHeight > 0 && edged(el)) card = el;
    else queue.push(...[...el.children].filter((c): c is HTMLElement => c instanceof HTMLElement));
  }
  card ??= next;
  const box = card.getBoundingClientRect();
  let opacity = 1;
  for (let n: HTMLElement | null = card; n && n !== tray; n = n.parentElement) opacity *= parseFloat(getComputedStyle(n).opacity);
  const covered: string[] = [];
  const xs = [box.left + 16, (box.left + box.right) / 2, box.right - 16];
  // Each pixel row at its centre: WebKit counts a point exactly on a clip's edge as inside.
  for (let y = Math.floor(box.top) - ring; y <= Math.floor(box.top) + 1; y++) {
    for (const x of xs) {
      const hit = document.elementFromPoint(x, y + 0.5);
      if (hit && root.contains(hit)) covered.push(`${Math.round(x)},${y} ${hit.tagName.toLowerCase()}.${String(hit.className).split(' ')[0]}`);
    }
  }
  return {
    pinned: root.hasAttribute('data-sx-root'),
    card: { cls: String(card.className), top: box.top },
    headerBottom: root.getBoundingClientRect().bottom,
    under: root.hasAttribute('data-sx-under'),
    opacity,
    covered,
  } as const;
}, RING);

/** Two looks a quarter of a second apart, each after every finite motion has ended,
 *  read the same header and the same first block in the same place. */
async function still(page: Page) {
  let last: string | null = null;
  await expect.poll(async () => {
    await finishTimedMotion(page);
    const now = JSON.stringify(await readFirstBlock(page));
    const same = now === last;
    last = now;
    return same;
  }, { message: 'the page comes to rest under its header', intervals: [250] }).toBe(true);
}

/** Pages that draw the page header, and how each is reached. A watch is reached from the list. */
const SWEEP: readonly [string, (page: Page) => Promise<void>][] = [
  ['/en/watches', (page) => openWatches(page)],
  ['/ar/watches', (page) => openWatches(page, '', 'ar')],
  ['a watch', async (page) => { await openWatches(page); await watchCards(page).first().click(); await expect(page.locator('main h1#page-title')).toBeVisible(); }],
  ['/en/search', async (page) => { await stockWatches(page); await page.goto('/en/search'); await expect(watchCards(page).first()).toBeVisible(); }],
  ['/en/services', (page) => page.goto('/en/services').then(() => undefined)],
  ['/en/help', (page) => page.goto('/en/help').then(() => undefined)],
  ['/en/settings', (page) => page.goto('/en/settings').then(() => undefined)],
];

const SIZES = [
  ['at 390 wide', { viewport: { width: 390, height: 640 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }],
  ['on a desktop', { viewport: { width: 1440, height: 640 } }],
] as const;

for (const [size, use] of SIZES) {
  test.describe(`every page at rest ${size}`, () => {
    test.use(use);
    for (const [name, open] of SWEEP) {
      test(`${name}: the first block starts below the header, whole and unfaded`, async ({ page }) => {
        await open(page);
        await expect(page.locator('main h1').first()).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await still(page);
        const read = await readFirstBlock(page);
        if (!read?.card) throw new Error(`${name}: expected a first block below the header`);
        test.info().annotations.push({ type: read.pinned ? 'pinned' : 'unpinned', description: read.card.cls });
        expect(read.under).toBe(false);
        expect(read.card.top).toBeGreaterThanOrEqual(read.headerBottom);
        expect(read.opacity).toBe(1);
        expect(read.covered, 'no part of the header along the block\'s top edge').toEqual([]);
      });
    }

    test('a fractional scroll folds the header by exactly that much, with no reflow', async ({ page }) => {
      await openWatches(page);
      await still(page);
      const tray = page.locator(TRAY);
      await expect(tray.locator('[data-sx-root="B"][data-sx-ready]')).toHaveCount(1);
      const frame = () => tray.evaluate((node) => {
        const root = node.querySelector<HTMLElement>('[data-sx-root="B"][data-sx-ready]')!;
        const zone = root.querySelector<HTMLElement>('.bt-header-zone')!;
        let first = root.nextElementSibling as HTMLElement | null;
        while (first && (first.offsetParent === null || getComputedStyle(first).position === 'absolute')) first = first.nextElementSibling as HTMLElement | null;
        return { scrollTop: node.scrollTop, zone: zone.getBoundingClientRect().height, headerTop: root.getBoundingClientRect().top, firstTop: first!.getBoundingClientRect().top };
      });
      await tray.evaluate((node) => { node.style.overflowAnchor = 'none'; node.scrollTo(0, 0); });
      const rest = await frame();
      await tray.evaluate(async (node) => {
        node.scrollTo(0, 0.5);
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      });
      const moved = await frame();
      expect(moved.scrollTop).toBeGreaterThan(0);
      const reduced = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
      expect(Math.abs(moved.zone - (reduced ? rest.zone : rest.zone - moved.scrollTop)), reduced ? 'the fold waits under reduced motion' : 'the header folds exactly with the scroll').toBeLessThanOrEqual(0.02);
      expect(Math.abs(moved.headerTop - rest.headerTop), 'the pinned header does not move').toBeLessThanOrEqual(0.02);
      expect(Math.abs(moved.firstTop - (rest.firstTop - moved.scrollTop)), 'the page below moves without reflow').toBeLessThanOrEqual(0.02);
    });
  });
}
