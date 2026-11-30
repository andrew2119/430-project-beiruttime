import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openRoute, PAGE_ROUTES } from '../helpers/page-routes';

/**
 * The contrast scan must decide. When the scanner meets one computed colour it
 * cannot read, it reports its whole contrast rule as undecided with an error:
 * no failures and no passes, so a page in that state passes with nothing
 * checked. Every page the app serves, in both languages and both themes, as a
 * visitor meets it, must come back without an error, with text it judged and
 * with no failures. So must every dialog, menu, popover and choice list the
 * page opens, and every one the shell opens at desktop and phone width.
 */

const THEMES = ['light', 'dark'] as const;
const LOCALES = ['en', 'ar'] as const;
const PHONE = { width: 390, height: 844 };

/** A control that opens a dialog, menu, popover or choice list announces it. */
const OPENER = '[aria-haspopup]:not([aria-haspopup="false"])';

/**
 * Waits for the page to be at rest, as a person reads it: its loading
 * placeholders gone and nothing still drawing in, since text mid-way through a
 * fade or a colour change reads as low contrast. Endless pulses and
 * scroll-linked effects never finish, so they do not count as drawing in.
 */
async function atRest(page: Page) {
  await expect.poll(() => page.evaluate(async () => {
    // The component board shows loading placeholders as specimens; only real loading counts.
    if (document.querySelector(':is([aria-busy="true"], .pg-skeleton, .bt-skeleton, .bt-row-skeleton):not([data-component] *)')) return -1;
    const drawing = () => document.getAnimations().filter(animation => animation.playState === 'running' && animation.timeline === document.timeline && animation.effect?.getTiming().iterations !== Infinity);
    const first = drawing();
    await Promise.all(first.map(animation => animation.finished.catch(() => undefined)));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return first.length + drawing().length;
  }), { timeout: 15_000 }).toBe(0);
}

/** Scans a page or one part of it and proves the scan decided; returns how many pieces of text it judged. */
async function scan(page: Page, where: string, include?: string) {
  const builder = new AxeBuilder({ page }).withRules(['color-contrast']);
  const result = await (include ? builder.include(include) : builder).analyze();
  expect(result.incomplete.filter(rule => rule.error).map(rule => `${where}: ${rule.id}: ${rule.error?.message}`)).toEqual([]);
  expect(result.violations.flatMap(rule => rule.nodes.map(node => `${where}: ${node.target.join(' ')}`))).toEqual([]);
  return [...result.passes, ...result.violations].flatMap(rule => rule.nodes).length;
}

/**
 * Opens each control under `scope` that opens something, one kind and name at
 * a time (a list of rows with the same menu is one menu), scans what it opened
 * at rest, and closes it again. Returns the openers it found and the text the
 * scans judged, so a page whose popups hold no text at all is still visible.
 */
async function scanPopups(page: Page, where: string, scope: string) {
  // A typing field opens its suggestions only once something is typed, so a click cannot open it.
  const openers = await page.locator(`${scope} ${OPENER}:not(input, textarea):visible`).evaluateAll((elements, outside) =>
    elements.filter(element => (!outside || !element.closest('main')) && !element.matches(':disabled, [aria-disabled="true"]')).map(element => {
      element.setAttribute('data-contrast-opener', '');
      return `${element.getAttribute('aria-haspopup')}|${element.getAttribute('aria-label') ?? element.textContent?.trim() ?? ''}`;
    }), scope === 'body');
  const seen = new Set<string>();
  let judged = 0;
  for (const [index, key] of openers.entries()) {
    if (seen.has(key)) continue;
    seen.add(key);
    const opener = page.locator('[data-contrast-opener]').nth(index);
    await opener.click();
    await expect(opener, `${where}: ${key} opens`).toHaveAttribute('aria-expanded', 'true');
    const controls = await opener.getAttribute('aria-controls');
    const opened = controls ? `[id="${controls}"]` : '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
    await expect(page.locator(opened).first(), `${where}: ${key} shows what it opens`).toBeVisible();
    await atRest(page);
    judged += await scan(page, `${where} with ${key} open`, opened);
    await page.keyboard.press('Escape');
    await expect(opener, `${where}: ${key} closes`).not.toHaveAttribute('aria-expanded', 'true');
    await atRest(page);
  }
  return { openers: seen.size, judged };
}

for (const route of PAGE_ROUTES) for (const locale of LOCALES) for (const theme of THEMES) {
  test(`/${locale}${route} in ${theme}: the contrast scan decides and finds nothing under 4.5:1, with each of its popups open too`, async ({ page, baseURL }) => {
    // A dynamic route opens its parent page first to find a real link, and each popup is opened in turn.
    test.setTimeout(Math.max(test.info().timeout, 90_000));
    await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
    await openRoute(page, locale, route);
    await page.evaluate(() => document.fonts.ready);
    await atRest(page);
    expect(await scan(page, `/${locale}${route}`)).toBeGreaterThan(0);
    const popups = await scanPopups(page, `/${locale}${route}`, 'main');
    if (popups.openers > 0) expect(popups.judged, `/${locale}${route}: its popups hold text the scan judged`).toBeGreaterThan(0);
  });
}

for (const width of ['desktop', 'phone'] as const) for (const locale of LOCALES) for (const theme of THEMES) {
  test(`the shell's menus and dialogs at ${width} width in ${locale} and ${theme}: the contrast scan decides and finds nothing under 4.5:1`, async ({ page, baseURL }) => {
    test.setTimeout(Math.max(test.info().timeout, 90_000));
    if (width === 'phone') await page.setViewportSize(PHONE);
    await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
    await openRoute(page, locale, '/watches');
    await page.evaluate(() => document.fonts.ready);
    await atRest(page);
    const popups = await scanPopups(page, `the shell at ${width} width in /${locale}`, 'body');
    expect(popups.openers, 'the shell offers at least one menu or dialog').toBeGreaterThan(0);
    expect(popups.judged, 'the shell popups hold text the scan judged').toBeGreaterThan(0);
  });
}
