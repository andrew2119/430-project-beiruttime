import { expect, type Locator, type Page } from '@playwright/test';
import { TRAY } from './header-fold';

/**
 * A list inside a box on a page shows a fixed number of rows and scrolls inside
 * the box, so the page never grows with the data. The foundation box is
 * `ScrollRegion` (packages/ui/src/foundation/layout.tsx): a named
 * `.bt-scroll-region` that marks `data-overflow-y` while rows wait past its
 * edge and becomes a keyboard stop only then. These read what a person sees.
 */

/** A foundation scroll box, found by its accessible name. */
export const scrollBox = (page: Page, name: string | RegExp) => page.locator('.bt-scroll-region').and(page.getByRole('region', { name }));

/** The visible area of a box, inside its borders and scrollbars. */
const visibleArea = (box: Locator) =>
  box.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top + el.clientTop, bottom: r.top + el.clientTop + el.clientHeight };
  });

/** How many rows sit wholly inside the box's visible area. */
export async function rowsInView(box: Locator, rows: Locator): Promise<number> {
  const area = await visibleArea(box);
  const rects = await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ top: r.top, bottom: r.bottom })));
  return rects.filter((r) => r.top >= area.top - 1 && r.bottom <= area.bottom + 1).length;
}

/** The box holds about `about` rows, keeps the rest below its edge, is a named
 *  region, and is a keyboard stop because it overflows. */
export async function expectBoxed(box: Locator, rows: Locator, about: number) {
  await expect(box).toHaveRole('region');
  await expect(box).toHaveAttribute('aria-label', /\S/);
  await expect(box).toHaveAttribute('data-overflow-y', '');
  await expect(box).toHaveAttribute('tabindex', '0');
  const shown = await rowsInView(box, rows);
  expect(shown, `rows in view (about ${about})`).toBeGreaterThanOrEqual(about - 1);
  expect(shown, `rows in view (about ${about})`).toBeLessThanOrEqual(about + 1);
  const { scroll, client } = await box.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  expect(scroll).toBeGreaterThan(client);
}

/** The main tray's (the shell's own scroller) height, which a boxed list must not change. */
export const trayHeight = (page: Page) => page.locator(TRAY).evaluate((el) => el.scrollHeight);

/** A part's height once its arrival motion has settled (two reads a beat apart agree). */
export async function settledHeight(part: Locator): Promise<number> {
  const read = () => part.evaluate((el) => Math.round(el.getBoundingClientRect().height));
  let last = await read();
  await expect
    .poll(async () => {
      await new Promise((done) => setTimeout(done, 250));
      const now = await read();
      const same = now === last;
      last = now;
      return same;
    })
    .toBe(true);
  return last;
}

/** The element is wholly inside the box's visible area. */
export async function inView(box: Locator, item: Locator) {
  const area = await visibleArea(box);
  const r = await item.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { top: b.top, bottom: b.bottom };
  });
  return r.top >= area.top - 1 && r.bottom <= area.bottom + 1;
}

/** Focuses the last thing the keyboard reaches before the box, in document order. */
async function focusJustBefore(box: Locator) {
  await box.evaluate((el) => {
    const tabbable = [...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')].filter(
      (node) =>
        node.tabIndex >= 0 &&
        !(node as HTMLButtonElement).disabled &&
        !node.closest('[inert], [aria-hidden="true"]') &&
        node.getClientRects().length > 0 &&
        el.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING &&
        !node.contains(el),
    );
    tabbable.at(-1)?.focus();
  });
}

/**
 * The keyboard reaches the last row and leaves the box again (no trap). While
 * rows wait past an edge the box is a stop of its own, the one just before its
 * rows. Then:
 * - with `stops` (what takes focus in the rows, in order), Shift+Tab from the
 *   first row lands on the box, and Tab walks every row's stop, the box
 *   scrolling each into view;
 * - without, the rows take no focus: Tab from the last thing above the box (or
 *   `before`) lands on the box, which scrolls to its end with End.
 */
export async function expectKeyboardReachesLastRow(page: Page, box: Locator, rows: Locator, { before, stops }: { before?: Locator; stops?: Locator } = {}) {
  if (stops) {
    await stops.first().focus();
    await page.keyboard.press('Shift+Tab');
    await expect(box).toBeFocused();
    const count = await stops.count();
    for (let i = 0; i < count; i += 1) {
      await page.keyboard.press('Tab');
      await expect(stops.nth(i)).toBeFocused();
    }
    await expect.poll(() => inView(box, stops.last())).toBe(true);
  } else {
    if (before) await before.focus();
    else await focusJustBefore(box);
    await page.keyboard.press('Tab');
    await expect(box).toBeFocused();
    await page.keyboard.press('End');
    await expect.poll(() => inView(box, rows.last())).toBe(true);
  }
  // The box scrolled to bring the last row in, not the page around it.
  expect(await box.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  // No trap: the next Tab leaves the box.
  await page.keyboard.press('Tab');
  expect(await box.evaluate((el) => el.contains(document.activeElement))).toBe(false);
}
