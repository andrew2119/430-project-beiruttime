import { expect, type Page } from '@playwright/test';

/**
 * Every page with its own address, for the checks that read what a page says.
 * Every one of them is read: no page formats dates, numbers or money itself any
 * more (`web/tests/format-gate.test.ts` keeps it that way).
 * Pages whose address needs a record id are read through their components on
 * the board and in unit tests, not here. The home address only leads to Watches.
 */
export const READING_ROUTES: readonly { route: string }[] = [
  { route: '/about' }, { route: '/account' }, { route: '/account/data' }, { route: '/account/external' }, { route: '/account/security' },
  { route: '/appointments' },
  { route: '/auction-policy' }, { route: '/brand-quotes' }, { route: '/business' },
  { route: '/business/appointments' },
  { route: '/business-intake' }, { route: '/business/contacts' }, { route: '/business/customizations' },
  { route: '/business/cleaning' }, { route: '/business/job-changes' }, { route: '/business/membership' }, { route: '/business/payout-account' }, { route: '/business/quality' },
  { route: '/business/review-history' },
  { route: '/business/work' }, { route: '/buyer' }, { route: '/buying' },
  { route: '/cancellations' }, { route: '/care/cleaning' }, { route: '/care/enlargement' }, { route: '/care/fit' }, { route: '/care/reduction' },
  { route: '/checkout' }, { route: '/consent' }, { route: '/custom-requests' },
  { route: '/customize' }, { route: '/disputes' }, { route: '/help' }, { route: '/image-credits' }, { route: '/inbox' }, { route: '/messages' },
  { route: '/notification-devices' },
  { route: '/offers' }, { route: '/operations/auction-exceptions' }, { route: '/operations/audit' },
  { route: '/operations/dashboard' }, { route: '/operations/fraud-signals' }, { route: '/operations/payouts' }, { route: '/operations/inspections' }, { route: '/operations/moderation' },
  { route: '/operations/verification' }, { route: '/prices' }, { route: '/questions' },
  { route: '/repair-quotes' }, { route: '/search' }, { route: '/seller/auctions' },
  { route: '/seller/dashboard' }, { route: '/seller/lifecycle' }, { route: '/seller/listings' },
  { route: '/seller/payout-recipient' }, { route: '/seller/verification' }, { route: '/seller/withdrawals' }, { route: '/seller/import' },
  { route: '/services' }, { route: '/settings' }, { route: '/watches' },
  { route: '/inbox/email' },
];

/** Opens a page in any frame, old or new, and waits until nothing is still loading. */
export async function openForReading(page: Page, path: string) {
  const response = await page.goto(path);
  expect(response?.ok(), `${path} answers`).toBe(true);
  await expect(page.locator('#main-content')).toBeVisible();
  await expect(page.locator('.bt-page-wait, .bt-placeholder:visible, .ui-skeleton:visible')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/**
 * The words a person reads in the page body, one entry per text run. References,
 * codes and typed values are left out: they are shown exactly as written, in
 * their own direction, and are not prose. Amounts are often isolated in their own
 * direction too, so a check on amounts asks for the isolated runs as well.
 */
export function readingText(page: Page, { isolated = false } = {}): Promise<string[]> {
  return page.locator('#main-content').evaluate((root, withIsolated) => {
    const kept = `${withIsolated ? '' : 'bdi, '}code, kbd, pre, samp, input, textarea, select, script, style, [dir="ltr"], [aria-hidden="true"], [hidden]`;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), found: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement, text = node.textContent?.replace(/\s+/g, ' ').trim();
      // Only what the page body sets apart: the whole English document is itself marked left to right.
      const apart = parent?.closest(kept);
      if (!parent || !text || (apart && root.contains(apart)) || !parent.checkVisibility({ checkVisibilityCSS: true })) continue;
      found.push(text);
    }
    return found;
  }, isolated);
}

/** Every visible date in the page body: its machine value and the words shown for it. */
export function shownDates(page: Page): Promise<{ value: string; text: string }[]> {
  return page.locator('#main-content time[datetime]').evaluateAll((nodes) =>
    nodes.filter((node) => node.checkVisibility({ checkVisibilityCSS: true }))
      .map((node) => ({ value: node.getAttribute('datetime') ?? '', text: (node.textContent ?? '').replace(/\s+/g, ' ').trim() })));
}

/**
 * Text the page body forces left to right that is not a reference shown as
 * written. Only the shared `Verbatim` part (marked `data-verbatim`) and typed
 * fields force that direction; a number, an amount or a time inside a sentence
 * keeps the page's direction and is written by the shared formatter.
 */
export function forcedLeftToRight(page: Page): Promise<string[]> {
  return page.locator('#main-content').evaluate((root) => {
    const own = '[data-verbatim], code, kbd, pre, samp, input, textarea, select, script, style, [aria-hidden="true"], [hidden]';
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), found: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement, text = node.textContent?.replace(/\s+/g, ' ').trim();
      const forced = parent?.closest('[dir="ltr"]'), apart = parent?.closest(own);
      if (!parent || !text || !forced || !root.contains(forced) || (apart && root.contains(apart)) || !parent.checkVisibility({ checkVisibilityCSS: true })) continue;
      found.push(text);
    }
    return found;
  });
}
