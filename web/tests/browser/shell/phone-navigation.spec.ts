import { test, expect, type Page } from '@playwright/test';
import { TOUCH_TARGET, TOUCH_EPSILON, undersizedTargets } from '../helpers/touch-targets';
import { textBreaks, describeBreaks } from '../helpers/bounded-boxes';
import { chooseTheme } from '../fixtures/worst-case';
import { openAtRest } from '../visual/at-rest';

/**
 * On a phone the dock and the drawer are the rail's collapsed state.
 * The dock carries the first main destinations and a Menu button; the drawer draws the same rail
 * as a floating panel from the reading start edge.
 */

const COPY = {
  en: { menu: 'Open navigation', drawer: 'Navigation', dock: 'Main destinations', more: 'Menu', close: 'Close navigation' },
  ar: { menu: 'افتح قائمة التنقل', drawer: 'التنقل', dock: 'الوجهات الرئيسية', more: 'القائمة', close: 'أغلق قائمة التنقل' },
} as const;

async function phone(page: Page, path: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(path);
}

for (const locale of ['en', 'ar'] as const) {
  const t = COPY[locale];
  test.describe(`phone navigation in ${locale}`, () => {
    test('the drawer traps focus, Escape closes it and focus returns to its trigger', async ({ page }) => {
      await phone(page, `/${locale}/watches`);
      const trigger = page.getByRole('button', { name: t.menu, exact: true });
      await trigger.click();
      const drawer = page.getByRole('dialog', { name: t.drawer, exact: true });
      await expect(drawer).toBeVisible();
      for (let step = 0; step < 30; step++) {
        await page.keyboard.press('Tab');
        await expect.poll(() => drawer.evaluate(node => node.contains(document.activeElement))).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });

    test('the drawer floats from the reading start edge with no handle and the full rail', async ({ page }) => {
      await phone(page, `/${locale}/watches`);
      await page.getByRole('button', { name: t.menu, exact: true }).click();
      const drawer = page.getByRole('dialog', { name: t.drawer, exact: true });
      await expect(drawer).toBeVisible();
      await page.waitForTimeout(400);
      const box = (await drawer.boundingBox())!;
      expect(box.width).toBeLessThanOrEqual(246);
      expect(box.y).toBeGreaterThanOrEqual(10);
      expect(844 - (box.y + box.height), 'the panel keeps its gap above the bottom edge').toBeGreaterThanOrEqual(10);
      const close = (await drawer.getByRole('button', { name: t.close, exact: true }).boundingBox())!;
      const closeEnd = locale === 'ar' ? close.x - box.x : box.x + box.width - (close.x + close.width);
      expect(closeEnd, 'the close X sits 4px in from the panel end edge').toBeCloseTo(4, 0);
      expect(close.y - box.y, 'the close X sits 4px below the panel top').toBeCloseTo(4, 0);
      expect(await drawer.evaluate(node => getComputedStyle(node).paddingTop), 'the rail starts 52px down, under the close X').toBe('52px');
      await expect(drawer.locator('.bt-shell-brand'), 'the drawer draws the whole rail, brand row included').toBeVisible();
      if (locale === 'ar') expect(390 - (box.x + box.width)).toBeCloseTo(10, 0);
      else expect(box.x).toBeCloseTo(10, 0);
      await expect(drawer.locator('.bt-sheet-handle')).toBeHidden();
      await expect(drawer.getByRole('navigation', { name: t.drawer, exact: true })).toBeVisible();
      await expect(drawer.locator('.bt-shell-profile')).toBeVisible();
      expect(await undersizedTargets(page)).toEqual([]);
    });

    test('the drawer opens and closes cleanly three times in a row', async ({ page }) => {
      await phone(page, `/${locale}/watches`);
      const trigger = page.getByRole('button', { name: t.menu, exact: true });
      const drawer = page.getByRole('dialog', { name: t.drawer, exact: true });
      for (let round = 0; round < 3; round++) {
        await trigger.click();
        await expect(drawer).toBeVisible();
        await drawer.getByRole('button', { name: t.close, exact: true }).click();
        await expect(drawer).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
    });

    test('the dock and the drawer reach separate destinations with in-app navigation', async ({ page }) => {
      await phone(page, `/${locale}/watches`);
      const dock = page.getByRole('navigation', { name: t.dock, exact: true });
      const links = dock.getByRole('link');
      expect(await links.count()).toBeLessThanOrEqual(3);
      await expect(dock.locator('[aria-current="page"]')).toHaveCount(1);
      const menu = dock.getByRole('button', { name: t.more, exact: true });
      for (const tab of [...await links.all(), menu]) {
        const box = (await tab.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(TOUCH_TARGET - TOUCH_EPSILON);
        expect(box.height).toBeGreaterThanOrEqual(TOUCH_TARGET - TOUCH_EPSILON);
      }
      await menu.click();
      const drawer = page.getByRole('dialog', { name: t.drawer, exact: true });
      await expect(drawer).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(menu).toBeFocused();
      await menu.click();
      const documents: string[] = [];
      page.on('request', request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
      });
      await drawer.getByRole('link', { name: locale === 'en' ? 'Our perspective' : 'رؤيتنا', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/about$`));
      await expect(drawer).toHaveCount(0);
      await expect(page.locator('main h1')).toBeFocused();
      expect(documents, 'drawer links keep in-app navigation').toEqual([]);
      // Read the dock before the drawer opens: the open drawer hides the dock from role queries.
      await expect(links.first()).toBeVisible();
      const hrefs = await links.evaluateAll(nodes => nodes.map(node => node.getAttribute('href')));
      expect(hrefs.length).toBeGreaterThan(0);
      await menu.click();
      await expect(drawer).toBeVisible();
      for (const href of hrefs) await expect(drawer.locator(`a[href="${href}"]`).first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
    });

    test('dock labels stay whole words at every phone width', async ({ page }) => {
      for (const width of [390, 360, 340, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`/${locale}/watches`);
        const breaks = await textBreaks(page, '.bt-shell-dock');
        expect(breaks, describeBreaks(breaks)).toEqual([]);
        const labels = await page.locator('.bt-shell-dock .bt-destination-label').evaluateAll(nodes => nodes.map(node => node.getClientRects().length));
        for (const lines of labels) expect(lines).toBe(1);
      }
    });

    test('the keyboard hides the dock only while text entry shrinks the visual viewport', async ({ page }) => {
      await phone(page, `/${locale}/watches`);
      const dock = page.getByRole('navigation', { name: t.dock, exact: true });
      await expect(dock).toBeVisible();
      // The page's own search field: a field planted into the page can be swept away when the page renders again.
      await page.locator('main input[enterkeyhint="search"]').focus();
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => innerHeight * 0.5 });
        visualViewport!.dispatchEvent(new Event('resize'));
      });
      await expect(dock).toBeHidden();
      await page.evaluate(() => {
        Reflect.deleteProperty(visualViewport!, 'height');
        visualViewport!.dispatchEvent(new Event('resize'));
      });
      await expect(dock).toBeVisible();
      await expect(page.locator('meta[name=viewport]')).toHaveAttribute('content', /viewport-fit=cover/);
    });
  });
}

test('the shell switches between rail and dock at 850px and an open drawer closes on widening', async ({ page }) => {
  await page.setViewportSize({ width: 851, height: 900 });
  await page.goto('/en/watches');
  await expect(page.locator('.bt-shell-rail')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeHidden();
  await page.setViewportSize({ width: 850, height: 900 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
  await expect(drawer).toBeVisible();
  await page.setViewportSize({ width: 851, height: 900 });
  await expect(drawer).toHaveCount(0);
  await expect(page.locator('.bt-shell-rail')).toBeVisible();
  await expect(page.locator('.bt-shell-dock')).toBeHidden();
});

test('landscape phones keep the top bar and dock clear of the notch', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/en/watches');
  await expect(page.locator('.bt-shell-topbar')).toBeVisible();
  const rules = await page.evaluate(() => [...document.styleSheets].flatMap(sheet => {
    try { return [...sheet.cssRules].map(rule => rule.cssText); } catch { return []; }
  }).join('\n'));
  for (const edge of ['top', 'left', 'right', 'bottom']) expect(rules).toContain(`safe-area-inset-${edge}`);
  const bar = (await page.locator('.bt-shell-topbar').boundingBox())!, dock = (await page.locator('.bt-shell-dock').boundingBox())!;
  expect(bar.x).toBeGreaterThanOrEqual(0);
  expect(dock.y + dock.height).toBeLessThanOrEqual(390 + TOUCH_EPSILON);
});

// Diagnostic only, never for main: records when the page hears of its size on Safari's engine.
test.describe('diagnostic sizes', () => {
  test.skip(({ browserName }) => browserName !== 'webkit', 'Safari engine only');
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const diag: unknown[] = [];
      (window as unknown as { __btDiag: unknown[] }).__btDiag = diag;
      let last = performance.now();
      const beat = () => { const now = performance.now(); if (now - last > 120) diag.push({ k: 'frame-gap', t: now, gap: Math.round(now - last), inner: innerWidth }); last = now; requestAnimationFrame(beat); };
      requestAnimationFrame(beat);
      addEventListener('resize', () => diag.push({ k: 'resize', t: performance.now(), inner: innerWidth }));
      const media = matchMedia('(max-width: 850px)');
      media.addEventListener('change', () => diag.push({ k: 'mql', t: performance.now(), inner: innerWidth, m: media.matches }));
      document.addEventListener('visibilitychange', () => diag.push({ k: 'vis', t: performance.now(), v: document.visibilityState }));
      addEventListener('DOMContentLoaded', () => {
        diag.push({ k: 'dcl', t: performance.now(), inner: innerWidth });
        new ResizeObserver(() => diag.push({ k: 'ro-html', t: performance.now(), w: document.documentElement.clientWidth })).observe(document.documentElement);
        new MutationObserver((records) => { for (const r of records) for (const n of r.removedNodes) if (n instanceof HTMLElement && n.id === 'S:0') diag.push({ k: 'revealed', t: performance.now() }); }).observe(document.body, { childList: true });
      });
      addEventListener('load', () => diag.push({ k: 'load', t: performance.now(), inner: innerWidth }));
    });
  });
  test.afterEach(async ({ page }, info) => {
    const diag = await page.evaluate(() => (window as unknown as { __btDiag?: unknown[] }).__btDiag ?? []).catch((error) => [String(error)]);
    const fit = await page.locator('.hx-titlerow').first().getAttribute('data-fit').catch(() => 'none');
    console.log(`DIAG ${info.title} status=${info.status} fit=${fit} ${JSON.stringify(diag)}`);
  });

  for (let round = 0; round < 12; round++) {
    test(`drawer widening round ${round}`, async ({ page }) => {
      await page.setViewportSize({ width: 851, height: 900 });
      await page.goto('/en/watches');
      await expect(page.locator('.bt-shell-rail')).toBeVisible();
      await page.setViewportSize({ width: 850, height: 900 });
      await page.getByRole('button', { name: 'Open navigation' }).click();
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
      await page.setViewportSize({ width: 851, height: 900 });
      await expect(drawer).toHaveCount(0);
    });

    for (const theme of ['dark', 'light'] as const) {
      test(`about title ${theme} round ${round}`, async ({ page, context, baseURL }) => {
        await chooseTheme(context, baseURL!, theme);
        await openAtRest(page, '/en/about');
        const breaks = await textBreaks(page);
        expect(breaks, describeBreaks(breaks)).toEqual([]);
      });
    }
  }
});
