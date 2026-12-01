import { test, expect } from '@playwright/test';
import { readFocusIndicator } from '../helpers/focus-indicator';

/**
 * A new page announces itself by its heading: client navigation moves focus to the first h1
 * without a ring and without scrolling the page past it, the skip link reaches the content,
 * and a language-only change keeps focus and scroll where the reader left them.
 */

test('the skip link reaches the main content', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/watches');
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
});

for (const locale of ['en', 'ar'] as const) {
  test(`client navigation in ${locale} focuses the destination heading with no ring`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/${locale}/watches`);
    const documents: string[] = [];
    page.on('request', request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
    });
    const about = page.locator('.bt-shell-rail').getByRole('link', { name: locale === 'en' ? 'Our perspective' : 'رؤيتنا', exact: true });
    await about.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/${locale}/about$`));
    const heading = page.locator('main h1');
    await expect(heading).toBeFocused();
    const indicator = (await heading.evaluate(readFocusIndicator))!;
    expect(indicator.ratio, 'a heading that only receives focus paints no ring').toBe(1);
    expect(indicator.rings).toEqual([]);
    expect(await page.locator('main').evaluate(node => node.scrollTop)).toBe(0);
    expect(documents).toEqual([]);
  });
}

test('a language-only change keeps focus on the language row and the scroll where it was', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/watches');
  // The watches must have filled the page first: its scroll room holds still between two looks.
  let room = -1;
  await expect.poll(async () => {
    const now = await page.locator('main').evaluate(node => node.scrollHeight - node.clientHeight);
    const settled = now > 0 && now === room;
    room = now;
    return settled;
  }).toBe(true);
  await page.locator('main').evaluate(node => node.scrollTo({ top: 200, behavior: 'instant' }));
  const before = await page.locator('main').evaluate(node => node.scrollTop);
  const language = page.locator('.bt-shell-rail').getByRole('button', { name: 'العربية' });
  await language.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/ar\/watches$/);
  await expect(page.locator('main h1')).not.toBeFocused();
  const row = page.locator('.bt-shell-rail').getByRole('button', { name: 'English' });
  await expect(row).toBeFocused();
  // The new language's page may be shorter, so it keeps the old scroll as far as it can reach.
  const after = await page.locator('main').evaluate(node => ({ top: node.scrollTop, reach: node.scrollHeight - node.clientHeight }));
  expect(after.top).toBeCloseTo(Math.min(before, after.reach), -1);
});

test('the language switch cross-fades once and settles in the new direction', async ({ page }, testInfo) => {
  test.skip(testInfo.project.use.contextOptions?.reducedMotion === 'reduce', 'reduced motion switches without the cross-fade; the reduced motion block covers it');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/watches');
  await page.locator('.bt-shell-rail').getByRole('button', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-bt-theme-transition', '');
  await expect(page.locator('html')).not.toHaveAttribute('data-bt-theme-transition', '', { timeout: 2000 });
  await expect(page.locator('.bt-shell')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.bt-shell')).toHaveAttribute('lang', 'ar');
});

test.describe('reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });
  test('the language switch changes in place without a cross-fade', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/en/watches');
    await page.locator('.bt-shell-rail').getByRole('button', { name: 'العربية' }).click();
    await expect(page.locator('.bt-shell')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).not.toHaveAttribute('data-bt-theme-transition', '');
  });
});

// Diagnostic only, not for main: the page's scroll and height through a language-only change.
for (let round = 0; round < 20; round++) test(`diagnostic language scroll round ${round}`, async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'diagnostic for the engine that fails');
  await page.addInitScript(() => {
    const d: unknown[] = []; (window as unknown as { __btDiag: unknown[] }).__btDiag = d;
    let last = '';
    const look = (k: string) => { const m = document.querySelector('main'); if (!m) return; const now = `${m.scrollTop}/${m.scrollHeight - m.clientHeight}`; if (k === 'f' && now === last) return; last = now; d.push({ k, t: Math.round(performance.now()), top: m.scrollTop, reach: m.scrollHeight - m.clientHeight, lang: document.documentElement.lang, fade: document.documentElement.hasAttribute('data-bt-theme-transition') }); };
    const beat = () => { look('f'); requestAnimationFrame(beat); }; requestAnimationFrame(beat);
    addEventListener('bt:locale-settled', e => look(`settled:${(e as CustomEvent).detail}`));
    addEventListener('keydown', () => look('key'), true);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/watches');
  let room = -1;
  await expect.poll(async () => {
    const now = await page.locator('main').evaluate(node => node.scrollHeight - node.clientHeight);
    const settled = now > 0 && now === room;
    room = now;
    return settled;
  }).toBe(true);
  await page.locator('main').evaluate(node => node.scrollTo({ top: 200, behavior: 'instant' }));
  const before = await page.locator('main').evaluate(node => node.scrollTop);
  const language = page.locator('.bt-shell-rail').getByRole('button', { name: 'العربية' });
  await language.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/ar\/watches$/);
  await expect(page.locator('main h1')).not.toBeFocused();
  await expect(page.locator('.bt-shell-rail').getByRole('button', { name: 'English' })).toBeFocused();
  const after = await page.locator('main').evaluate(node => ({ top: node.scrollTop, reach: node.scrollHeight - node.clientHeight, t: Math.round(performance.now()) }));
  await page.waitForTimeout(2500);
  const late = await page.locator('main').evaluate(node => ({ top: node.scrollTop, reach: node.scrollHeight - node.clientHeight }));
  console.log(`DIAG language round ${round} before=${before} read=${JSON.stringify(after)} late=${JSON.stringify(late)} ${JSON.stringify(await page.evaluate(() => (window as unknown as { __btDiag: unknown[] }).__btDiag))}`);
  expect(after.top).toBeCloseTo(Math.min(before, after.reach), -1);
});
