import { test, expect } from '@playwright/test';
import { openRoute } from '../helpers/page-routes';

/**
 * The front of the marketplace is Watches.
 * The bare language addresses land there in the reader's language, and no Dashboard is
 * offered anywhere in the shell.
 */

const CASES = [
  { address: '/en', locale: 'en' },
  { address: '/en/', locale: 'en' },
  { address: '/ar', locale: 'ar' },
] as const;

for (const { address, locale } of CASES) {
  test(`${address} lands on Watches in ${locale}`, async ({ page }) => {
    await page.goto(address);
    await expect(page).toHaveURL(new RegExp(`/${locale}/watches$`));
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('main h1')).toBeVisible();
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  for (const locale of ['en', 'ar'] as const) {
    test(`no Dashboard is offered in ${locale} at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/${locale}/watches`);
      if (viewport.width <= 850) await page.getByRole('button', { name: locale === 'en' ? 'Open navigation' : 'افتح قائمة التنقل', exact: true }).click();
      const shell = page.locator('.bt-shell');
      await expect(shell.getByText(/dashboard/i)).toHaveCount(0);
      await expect(shell.getByText('لوحة التحكم')).toHaveCount(0);
      const bare = await page.locator('a[href]').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')).filter(href => href === '/' || href === '/en' || href === '/ar'));
      expect(bare, 'shell links go to a real page, not the bare address').toEqual([]);
    });
  }
}

test('the brand mark returns to Watches from any page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/about');
  await page.locator('.bt-shell-rail .bt-shell-brand').click();
  await expect(page).toHaveURL(/\/en\/watches$/);
});

test('the page walk opens the bare address on the page it lands on, when its two moves away overlap', async ({ page }) => {
  // A guest's bare address answers in a stream, so it leaves twice: the page's own redirect
  // and the one-second refresh the server writes as its fallback. Holding the landing page's
  // first request until the second move asks for it makes them overlap, as a slow runner does:
  // the second replaces the first before it lands.
  let release = () => {};
  const second = new Promise<void>(resolve => { release = resolve; });
  let asked = 0;
  await page.route(url => url.pathname === '/en/watches', async route => {
    if (!route.request().isNavigationRequest()) return route.continue();
    if (++asked > 1) release();
    // The refresh is due one second after the page is read; three is past it.
    else await Promise.race([second, new Promise(resolve => setTimeout(resolve, 3_000))]);
    // The replaced move's request is gone by the time it is let through.
    await route.continue().catch(() => {});
  });
  await openRoute(page, 'en', '/');
  await expect(page).toHaveURL(/\/en\/watches$/);
  expect(await page.evaluate(() => document.readyState)).toBe('complete');
  await expect(page.locator('main h1')).toBeVisible();
});

for (const variant of ['late-stall', 'late-stall-hold'] as const) {
  test(`diagnostic only: how the bare address leaves after a stalled page (${variant}), twenty rounds`, async ({ browser, baseURL, browserName }) => {
    test.setTimeout(600_000);
    let failures = 0;
    for (let round = 0; round < 20; round++) {
      const context = await browser.newContext({ baseURL });
      // The page's main thread stalls 1.3 s just after the bare address has loaded, as on a busy runner.
      await context.addInitScript(() => {
        if (location.pathname.replace(/\/$/, '') === '/en') addEventListener('load', () => setTimeout(() => { const end = performance.now() + 1_300; while (performance.now() < end); }, 0));
      });
      const page = await context.newPage();
      const start = Date.now();
      const events: string[] = [];
      const at = () => `${Date.now() - start}ms`;
      if (variant === 'late-stall-hold') {
        let release = () => {};
        const second = new Promise<void>(resolve => { release = resolve; });
        let asked = 0;
        await page.route(url => url.pathname === '/en/watches', async route => {
          if (!route.request().isNavigationRequest()) return route.continue();
          if (++asked > 1) release();
          else await Promise.race([second, new Promise(resolve => setTimeout(resolve, 3_000))]);
          await route.continue().catch(() => {});
        });
      }
      page.on('request', request => { if (request.isNavigationRequest()) events.push(`${at()} ask ${new URL(request.url()).pathname}`); });
      page.on('requestfailed', request => { if (request.isNavigationRequest()) events.push(`${at()} dropped ${new URL(request.url()).pathname} ${request.failure()?.errorText}`); });
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) events.push(`${at()} at ${new URL(frame.url()).pathname}`); });
      page.on('load', () => events.push(`${at()} load ${new URL(page.url()).pathname}`));
      let error = '';
      try {
        await page.goto('/en');
        events.push(`${at()} goto done`);
        await page.waitForURL(url => url.pathname.replace(/\/$/, '') !== '/en', { timeout: 15_000 });
        events.push(`${at()} wait done`);
      } catch (caught) {
        error = String((caught as Error).message).split('\n')[0];
        failures++;
      }
      await page.waitForTimeout(3_500);
      console.log(`[diag ${browserName} ${variant}] round ${round} ${error ? `FAILED ${error}` : 'ok'} | ${events.join(' | ')}`);
      await context.close();
    }
    console.log(`[diag ${browserName} ${variant}] failures ${failures} of 20`);
  });
}
