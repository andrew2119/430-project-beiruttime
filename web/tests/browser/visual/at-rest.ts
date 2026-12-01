import { expect, type Page } from '@playwright/test';
import { finishTimedMotion, settleHeaderFold } from '../helpers/header-fold';

/**
 * A page at rest: what a person sees once the page has finished arriving.
 *
 * Whatever is read or drawn while a page is still moving lands part of a pixel
 * off and differs from one load to the next, so every visual and computed
 * check waits for rest first. Rest is:
 * - the shell's frame is drawn: the page heading inside the main region, the
 *   desktop rail or the phone menu button for the screen's width, and the
 *   fonts loaded (the same frame tests/foundation/browser-matrix.js waits for);
 * - no page is still loading: no `.bt-page-wait`, no visible `.bt-placeholder` (every Skeleton and RowSkeleton bar carries it)
 *   and no visible busy loading State (a list still reading its answer, whose arrival is about to replace it);
 * - every visible page title row is hydrated: a part of the page streamed in late shows its server
 *   HTML until React hydrates it, and only hydrated code measures the title row and picks its fit;
 * - every finite time-based motion has ended (a page's arrival, a section's
 *   arrival and a row's entrance all run on the document timeline);
 * - the pinned header's fold matches the tray's scroll.
 */

/** The shell's breakpoint: at or under this width the phone frame is drawn. */
export const PHONE_WIDTH = 850;

/**
 * The page heading inside the main region, which every page draws once it has
 * arrived: the foundation frame's title, or the shared page header's title on
 * pages that lay themselves out without that frame (Watches, watch detail).
 */
export const PAGE_HEADING = '#main-content :is(.bt-page h1, h1.hx-title)';

/** A shared State still reading its answer (packages/ui/src/foundation/state.tsx). */
export const LOADING_STATE = '.bt-state[data-kind="loading"][aria-busy="true"]:visible';

/**
 * How many visible page title rows React has not yet hydrated, read in the page.
 *
 * Server HTML is drawn before React claims it; a part streamed in late stays unclaimed until
 * React hydrates it, and until then the title row keeps its one-line server layout, which a long
 * title on a phone overflows. React marks every node it claims with its own fiber key, and
 * the claim belongs to the tree on screen only once React commits it (the root's current tree);
 * the commit runs the row's measuring layout effect in that same task, so a committed row has
 * picked its fit.
 */
export function unhydratedTitleRows() {
  type Fiber = { tag: number; return: Fiber | null; alternate: Fiber | null; stateNode: { current?: Fiber } | null };
  // The host root (tag 3) holds the root, whose current tree is the one committed on screen.
  const onScreen = (fiber: Fiber | null) => {
    while (fiber?.return) fiber = fiber.return;
    return !!fiber && fiber.tag === 3 && fiber.stateNode?.current === fiber;
  };
  const committed = (row: Element) => {
    const key = Object.keys(row).find((name) => name.startsWith('__reactFiber$'));
    const fiber = key ? (row as unknown as Record<string, Fiber>)[key] : null;
    // A later render works on the fiber's other copy, so either copy may be the one on screen.
    return !!fiber && (onScreen(fiber) || onScreen(fiber.alternate));
  };
  return [...document.querySelectorAll<HTMLElement>('.hx-titlerow')].filter((row) => row.checkVisibility() && !committed(row)).length;
}

/** Waits for the shell's frame, the way the foundation browser matrix does. */
export async function waitForFrame(page: Page) {
  await expect(page.locator(PAGE_HEADING).first()).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate((phoneWidth) =>
          innerWidth <= phoneWidth
            ? !document.querySelector('.bt-shell-rail') && !!document.querySelector('.bt-shell-topbar button[aria-haspopup="dialog"]')
            : !!document.querySelector('.bt-shell-rail .bt-shell-navigation'),
        PHONE_WIDTH),
      { message: 'the navigation for this screen width is drawn' },
    )
    .toBe(true);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** Waits until the page has finished loading and moving. */
export async function settleAtRest(page: Page) {
  await expect(page.locator('.bt-page-wait')).toHaveCount(0);
  await expect(page.locator('.bt-placeholder:visible')).toHaveCount(0);
  // A list still reading shows a busy State; its answer then arrives with its own fade.
  await expect(page.locator(LOADING_STATE)).toHaveCount(0);
  await expect.poll(() => page.evaluate(unhydratedTitleRows), { message: 'every page title row is hydrated and measured' }).toBe(0);
  await finishTimedMotion(page);
  await settleHeaderFold(page);
}

/** Opens a route, proves it answered, and waits for it to come to rest. */
export async function openAtRest(page: Page, path: string) {
  const response = await page.goto(path);
  expect(response?.status(), `${path} answers`).toBe(200);
  await waitForFrame(page);
  await settleAtRest(page);
}
