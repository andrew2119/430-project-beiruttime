import { expect, type Page } from '@playwright/test';

type HeldWindow = Window & { __heldToastCloses?: number[] };

/**
 * Holds each toast's own auto-close, so a toast that has arrived keeps resting
 * for as long as a spec's checks take.
 *
 * The foundation toast store (packages/ui/src/foundation/toast-store.ts) closes
 * a toast from a timer it arms when the toast shows and re-arms after a pause
 * (hover, focus or a hidden tab), five seconds unless the toast sets its own
 * lifetime. A spec that raises two toasts one after another, then measures and
 * taps around them, needs both to rest at once; on a loaded machine the steps
 * between them can outlast the first toast's lifetime.
 *
 * Only the timer whose callback closes a toast by its revision
 * (`closeToast(entry.view.id, false, entry.view.revision)`; the property names
 * survive minification) is held, and its delay is recorded. Every other timer,
 * the toasts' enter and exit, and a dismissal by the person all run as they do
 * for users. Playwright's page clock replaces the page's timer by assignment
 * after this script has run, so the hold sits on an accessor and wraps whichever
 * timer is current.
 */
export async function holdToastAutoClose(page: Page) {
  await page.addInitScript(() => {
    const held: number[] = [];
    (window as HeldWindow).__heldToastCloses = held;
    const sourceOf = Function.prototype.toString;
    const hold = (inner: typeof window.setTimeout) =>
      function (handler: TimerHandler, timeout?: number, ...rest: unknown[]) {
        if (typeof handler === 'function' && /\.view\.revision\b/.test(sourceOf.call(handler))) {
          held.push(Number(timeout));
          // A handle that never fires, so the store's own clearTimeout still has one to clear.
          return inner(() => undefined, 2 ** 31 - 1);
        }
        return inner(handler, timeout, ...rest);
      } as typeof window.setTimeout;
    let current = hold(window.setTimeout);
    Object.defineProperty(window, 'setTimeout', {
      configurable: true,
      get: () => current,
      set: (next: typeof window.setTimeout) => {
        current = hold(next);
      },
    });
  });
}

/** The delays of the toast closes held so far, one per arming. */
function heldToastCloses(page: Page): Promise<number[]> {
  return page.evaluate(() => (window as HeldWindow).__heldToastCloses ?? []);
}

/**
 * Proves the hold engaged: at least `count` toast closes were armed and held.
 * The store arms a close as the toast is published, which can land a beat after
 * the card first shows, so this waits for the arming.
 */
export async function expectToastClosesHeld(page: Page, count: number) {
  await expect
    .poll(async () => (await heldToastCloses(page)).length, {
      message: "each toast's own close is held while the checks run",
    })
    .toBeGreaterThanOrEqual(count);
}

/** A resting toast card in the foundation outlet. */
export const TOAST = '.bt-toast-outlet[data-bt-toast-region] .bt-toast-card[data-bt-toast]';
