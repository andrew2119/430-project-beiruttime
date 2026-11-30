import { expect, test, type Page } from '@playwright/test';
import { chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import { readFocusIndicator } from '../helpers/focus-indicator';
import { openAtRest } from './at-rest';
import { shot } from './shot';

/**
 * The computed look of every public page, read against our own tokens.
 *
 * No colour, size or font is written here: each expected value is what the
 * browser resolves for a token from styles/tokens.css in the page's own theme,
 * read off a probe element, so the check follows the tokens wherever they go.
 * Each page is also shot at rest for the report.
 */
const ROUTES = [
  { name: 'services', route: '/services' },
  { name: 'about', route: '/about' },
] as const;

/** The value the browser resolves for each token on this page, in its theme. */
function resolveTokens(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = [
      'position: absolute',
      'visibility: hidden',
      'background-color: var(--bt-background)',
      'color: var(--bt-foreground)',
      'border-top: 1px solid var(--bt-card)',
      'border-bottom: 1px solid var(--bt-card-foreground)',
      'outline: 1px solid var(--bt-ring)',
      'font-family: var(--bt-font-body), sans-serif',
    ].join(';');
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const tokens = {
      background: style.backgroundColor,
      foreground: style.color,
      card: style.borderTopColor,
      cardForeground: style.borderBottomColor,
      ring: style.outlineColor,
      font: style.fontFamily,
    };
    probe.remove();
    return tokens;
  });
}

/** What the page really paints, read where each token is applied. */
function readPainted(page: Page) {
  return page.evaluate(() => {
    const read = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) throw Error(`No ${selector} on the page`);
      return getComputedStyle(node);
    };
    const body = read('body');
    const shell = read('.bt-shell');
    const tray = read('#main-content.bt-shell-content.pg-tray');
    return {
      theme: document.documentElement.dataset.theme,
      bodyBackground: body.backgroundColor,
      bodyColor: body.color,
      shellFont: shell.fontFamily,
      shellColor: shell.color,
      trayBackground: tray.backgroundColor,
      trayColor: tray.color,
    };
  });
}

for (const { locale, theme } of PREFERENCES) {
  for (const { name, route } of ROUTES) {
    test(`${name} paints its tokens in ${locale} ${theme}`, async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, theme);
      await openAtRest(page, localePath(locale, route));
      const tokens = await resolveTokens(page);
      const painted = await readPainted(page);
      await test.info().attach('computed', { body: JSON.stringify({ tokens, painted }, null, 2), contentType: 'application/json' });

      expect(painted.theme).toBe(theme);
      expect(painted.bodyBackground, 'the page ground').toBe(tokens.background);
      expect(painted.bodyColor, 'the page ink').toBe(tokens.foreground);
      expect(painted.shellColor, 'the shell ink').toBe(tokens.foreground);
      expect(painted.shellFont, 'the shell font').toBe(tokens.font);
      expect(painted.trayBackground, 'the main tray').toBe(tokens.card);
      expect(painted.trayColor, 'the main tray ink').toBe(tokens.cardForeground);

      await shot(page, `${name}-${locale}-${theme}`);
    });
  }
}

test('the first keyboard stop shows a focus indicator that stands out from the page', async ({ page }) => {
  await openAtRest(page, localePath('en', '/about'));
  await page.keyboard.press('Tab');
  const indicator = await page.evaluate(readFocusIndicator, undefined);
  await test.info().attach('focus', { body: JSON.stringify(indicator, null, 2), contentType: 'application/json' });
  expect(indicator, 'something takes focus').not.toBeNull();
  expect(indicator!.focusVisible, 'the keyboard focus is visible').toBe(true);
  // A focus indicator needs 3:1 against what it sits on to read as a change.
  expect(indicator!.ratio, 'focus indicator contrast').toBeGreaterThanOrEqual(3);
});
