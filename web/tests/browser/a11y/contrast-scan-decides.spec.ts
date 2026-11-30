import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openRoute, PAGE_ROUTES } from '../helpers/page-routes';

/**
 * The contrast scan must decide. When the scanner meets one computed colour it
 * cannot read, it reports its whole contrast rule as undecided with an error:
 * no failures and no passes, so a page in that state passes with nothing
 * checked. Every page the app serves, in both languages and both themes, as a
 * visitor meets it, must come back without an error, with text it judged and
 * with no failures. So must everything the page holds in closed folds, every
 * dialog, menu, popover and choice list it opens, and the phone menu sheet,
 * and the shell as each kind of signed-in person sees it.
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

/** Scans a page or one part of it and proves the scan decided; returns how much text it judged and what it left undecided. */
async function scan(page: Page, where: string, include?: string) {
  const builder = new AxeBuilder({ page }).withRules(['color-contrast']);
  const result = await (include ? builder.include(include) : builder).analyze();
  expect(result.incomplete.filter(rule => rule.error).map(rule => `${where}: ${rule.id}: ${rule.error?.message}`)).toEqual([]);
  expect(result.violations.flatMap(rule => rule.nodes.map(node => `${where}: ${node.target.join(' ')}`))).toEqual([]);
  return {
    judged: [...result.passes, ...result.violations].flatMap(rule => rule.nodes).length,
    undecided: result.incomplete.flatMap(rule => rule.nodes.map(node => `${where}: ${node.target.join(' ')}: ${node.any.map(check => check.message).join('; ')}`)),
  };
}

/** What an opener can open, when it does not name it. */
const POPUP = ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"])';

/**
 * Opens every closed fold, as a person does before using what it holds: a
 * closed fold keeps its content in the page but inert, out of reach.
 */
async function unfold(page: Page) {
  for (let round = 0; round < 5; round++) {
    const closed = page.locator('button[aria-controls][aria-expanded="false"]:not([aria-haspopup]):visible');
    const folds = await closed.evaluateAll(buttons => buttons
      .filter(button => !button.closest('[inert], [aria-hidden="true"]') && document.getElementById(button.getAttribute('aria-controls')!)?.hasAttribute('inert'))
      .map(button => { button.setAttribute('data-contrast-fold', ''); return true; }).length);
    if (folds === 0) return;
    for (let index = 0; index < folds; index++) await page.locator('[data-contrast-fold]').nth(index).click();
    await page.evaluate(() => document.querySelectorAll('[data-contrast-fold]').forEach(button => button.removeAttribute('data-contrast-fold')));
    await atRest(page);
  }
}

/**
 * Opens each control that opens something, one kind and name at a time (a
 * list of rows with the same menu is one menu), scans what it opened at rest,
 * and closes it again. Controls inside closed or hidden content are out of a
 * person's reach and are left alone. Returns the openers it opened, the text
 * the scans judged and what they left undecided, so a popup with no text the
 * scan could judge is visible.
 */
async function scanPopups(page: Page, where: string) {
  // A typing field opens its suggestions only once something is typed, so a click cannot open it.
  const openers = await page.locator(`${OPENER}:not(input, textarea):visible`).evaluateAll(elements => elements
    .filter(element => !element.closest('[inert], [aria-hidden="true"]') && !element.matches(':disabled, [aria-disabled="true"]'))
    .map((element, index) => {
      // Each opener keeps its own number, since a control swapped out on use takes its mark with it.
      element.setAttribute('data-contrast-opener', String(index));
      return `${element.getAttribute('aria-haspopup')}|${element.getAttribute('aria-label') ?? element.textContent?.trim() ?? ''}`;
    }));
  const seen = new Set<string>();
  let judged = 0;
  const undecided: string[] = [];
  for (const [index, key] of openers.entries()) {
    if (seen.has(key)) continue;
    seen.add(key);
    const opener = page.locator(`[data-contrast-opener="${index}"]`);
    await expect(opener, `${where}: ${key} is still on the page`).toHaveCount(1);
    // A light stand-in may swap in the full control on first use, so wait for what opens, not for the control.
    const named = await opener.getAttribute('aria-controls');
    await opener.click();
    let opened = named ? `[id="${named}"]` : `${POPUP}:not([hidden])`;
    if (!named) {
      const expanded = page.locator(`${OPENER}[aria-expanded="true"]`).first();
      if (await expanded.count()) {
        const controls = await expanded.getAttribute('aria-controls');
        if (controls) opened = `[id="${controls}"]`;
      }
    }
    await expect(page.locator(opened).first(), `${where}: ${key} opens what it names`).toBeVisible({ timeout: 10_000 });
    await atRest(page);
    const result = await scan(page, `${where} with ${key} open`, opened);
    judged += result.judged;
    undecided.push(...result.undecided);
    await page.keyboard.press('Escape');
    await expect(page.locator(opened).first(), `${where}: ${key} closes`).toBeHidden({ timeout: 10_000 });
    await atRest(page);
  }
  return { openers: seen.size, judged, undecided };
}

for (const route of PAGE_ROUTES) for (const locale of LOCALES) for (const theme of THEMES) {
  test(`/${locale}${route} in ${theme}: the contrast scan decides and finds nothing under 4.5:1, folds and popups open too`, async ({ page, baseURL }) => {
    // A dynamic route opens its parent page first to find a real link, and each fold and popup is opened in turn.
    test.setTimeout(Math.max(test.info().timeout, 120_000));
    await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
    await openRoute(page, locale, route);
    await page.evaluate(() => document.fonts.ready);
    await atRest(page);
    expect((await scan(page, `/${locale}${route}`)).judged).toBeGreaterThan(0);
    await unfold(page);
    await scan(page, `/${locale}${route} unfolded`);
    const popups = await scanPopups(page, `/${locale}${route}`);
    if (popups.openers > 0) expect(popups.judged, `/${locale}${route}: its popups hold text the scan judged; undecided: ${popups.undecided.join(' | ')}`).toBeGreaterThan(0);
  });
}

// The phone frame trades the rail for a menu sheet; every page scan above runs at desktop width.
for (const locale of LOCALES) for (const theme of THEMES) {
  test(`the phone menu sheet in ${locale} and ${theme}: the contrast scan decides and finds nothing under 4.5:1`, async ({ page, baseURL }) => {
    test.setTimeout(Math.max(test.info().timeout, 90_000));
    await page.setViewportSize(PHONE);
    await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
    await openRoute(page, locale, '/watches');
    await page.evaluate(() => document.fonts.ready);
    await atRest(page);
    const popups = await scanPopups(page, `/${locale}/watches at phone width`);
    expect(popups.openers, 'the phone frame offers its menu').toBeGreaterThan(0);
    expect(popups.judged, `the phone popups hold text the scan judged; undecided: ${popups.undecided.join(' | ')}`).toBeGreaterThan(0);
  });
}

/**
 * Signed in, the shell adds the person's name and line, Account and Sign out,
 * the avatar, and a navigation group per role. The session is answered at its
 * own refresh, as the shell specs do, so no account is used.
 */
const API = '/api/web/v1';
type Grant = { organization_id: string; roles: string[]; permissions: string[] };
const PEOPLE: { kind: string; roles: string[]; grants: Grant[] }[] = [
  { kind: 'a buyer', roles: ['buyer'], grants: [] },
  { kind: 'a private seller', roles: ['buyer', 'private_seller'], grants: [] },
  { kind: 'a dealer', roles: ['buyer', 'dealer'], grants: [{ organization_id: 'business-1', roles: ['dealer'], permissions: [] }] },
  { kind: 'an operator', roles: ['operator'], grants: [] },
];
const FRAMES = [{ name: 'desk', width: 1440, height: 900 }, { name: 'phone', ...PHONE }] as const;

for (const person of PEOPLE) for (const frame of FRAMES) for (const locale of LOCALES) for (const theme of THEMES) {
  test(`the shell signed in as ${person.kind} on a ${frame.name} in ${locale} and ${theme}: the contrast scan decides and finds nothing under 4.5:1`, async ({ page, baseURL }) => {
    test.setTimeout(Math.max(test.info().timeout, 90_000));
    await page.route(url => url.pathname === `${API}/identity/v1/accounts/refresh`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      access_token: 'sample-token', token_type: 'Bearer', expires_in: 900,
      account: { id: 'account-1', email: 'reader@example.test', display_name: 'Sample Reader' },
      principal: { actor: { subject_id: 'account-1', session_id: 'session-1', organization_id: null }, roles: person.roles, permissions: [],
        organizations: person.grants.map(grant => grant.organization_id), organization_grants: person.grants },
      access_fingerprint: 'fingerprint-1',
    }) }));
    await page.setViewportSize({ width: frame.width, height: frame.height });
    await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
    await openRoute(page, locale, '/watches');
    await page.evaluate(() => document.fonts.ready);
    // The shell has drawn the person once their name is on it.
    await expect(page.locator(frame.name === 'desk' ? '.bt-shell-rail .bt-profile-name' : '.bt-shell-topbar .bt-shell-topbar-account[aria-label="Sample Reader"]')).toBeVisible();
    await atRest(page);
    const where = `/${locale}/watches signed in as ${person.kind} on a ${frame.name}`;
    expect((await scan(page, where)).judged).toBeGreaterThan(0);
    const popups = await scanPopups(page, where);
    if (frame.name === 'phone') expect(popups.openers, 'the phone frame offers its menu').toBeGreaterThan(0);
    if (popups.openers > 0) expect(popups.judged, `${where}: its popups hold text the scan judged; undecided: ${popups.undecided.join(' | ')}`).toBeGreaterThan(0);
  });
}
