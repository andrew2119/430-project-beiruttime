import { test, expect, type Browser, type CDPSession, type Locator, type Page } from '@playwright/test';

/**
 * The shared overlays on the component board, as a person meets them.
 *
 * On a computer: each window size takes its shared width, the four sheet
 * forms sit where their form says, a notification stays reachable over an
 * open window, and opening a window leaves the page where it was.
 *
 * On a phone: a sheet follows the finger one to one, closes past a quarter of
 * its size or on a quick flick, comes back from a slow short drag, meets
 * friction when pulled the wrong way, lets a scrolled body scroll first, lets
 * a nested window drag on its own, and keeps its last action inside its edge.
 * The finger is a real touch sent through the browser's own input pipeline,
 * which only Chromium offers, so this spec runs on desktop Chromium and opens
 * its own phone for the touch checks.
 */

const BOARD = '/internal/components';
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } as const;

const trigger = (page: Page, section: string, name = 'Open') => page.locator(`section[data-component="${section}"]`).getByRole('button', { name, exact: true }).first();
const openPanel = (page: Page) => page.locator('.bt-surface-panel[data-state="open"]');
/** Waits for every running transition on the element to finish. */
const settled = (target: Locator) => target.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => undefined))));
const rem = (page: Page) => page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));

async function openBoard(page: Page) {
  await page.goto(BOARD);
  await expect(page.locator('section[data-component="dialog"]')).toBeVisible();
}

async function phoneBoard(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ ...PHONE, baseURL, serviceWorkers: 'block' });
  const page = await context.newPage();
  await openBoard(page);
  return { context, page, cdp: await context.newCDPSession(page) };
}

/** Opens a sheet section on the phone and waits until its touch handling is in place. */
async function openSheet(page: Page, section: string) {
  await trigger(page, section).click();
  const panel = openPanel(page);
  await expect(panel).toBeVisible();
  await settled(panel);
  await touchReady(panel);
  return panel;
}

/** The touch handling loads on its own after a panel first shows; the panel says when it is in place. */
const touchReady = (panel: Locator) => expect(panel).toHaveAttribute('data-bt-drag-ready', '');
/** A released panel has come back once its return has finished and the drag's own translate is gone;
 * the translate reads zero from the moment the return starts, so it cannot tell on its own. */
const cameBack = (panel: Locator) => expect.poll(() => panel.evaluate(node =>
  !(node as HTMLElement).style.translate && node.getAnimations().every(animation => animation.playState !== 'running'))).toBe(true);

type Point = { x: number; y: number };
/** One touch event; `at` (ms since the epoch) is the time the page reads on it, otherwise the time it arrives. */
const touch = (cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', point?: Point, at?: number) =>
  cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y, id: 1 }] : [], ...(at === undefined ? {} : { timestamp: at / 1000 }) });

/**
 * Drags from `from` by (dx, dy) in `steps` moves, `pause` ms apart; then holds still for `hold` ms.
 * Each event carries the time it stands for, at least 8 ms apart, so the release speed the sheet
 * reads is the gesture's own and not how long the test machine took to deliver each event.
 */
async function drag(page: Page, cdp: CDPSession, from: Point, dx: number, dy: number, { steps = 10, pause = 16, hold = 0, release = true } = {}) {
  const begin = Date.now(), gap = Math.max(pause, 8);
  await touch(cdp, 'touchStart', from, begin);
  for (let step = 1; step <= steps; step++) {
    await touch(cdp, 'touchMove', { x: from.x + (dx * step) / steps, y: from.y + (dy * step) / steps }, begin + step * gap);
    if (pause) await page.waitForTimeout(pause);
  }
  if (hold) await page.waitForTimeout(hold);
  if (release) await touch(cdp, 'touchEnd', undefined, begin + steps * gap + Math.max(hold, 8));
}

/** The panel's drag offset along x and y, read from the translate the drag writes. */
const offset = (panel: Locator) => panel.evaluate(node => {
  const [x = '0', y = '0'] = (node as HTMLElement).style.translate.split(/\s+/);
  return { x: Number.parseFloat(x) || 0, y: Number.parseFloat(y) || 0 };
});
/** A point inside the panel's title, clear of fields and scrolled content. */
async function titlePoint(panel: Locator): Promise<Point> {
  const box = (await panel.locator('h2').first().boundingBox())!;
  return { x: box.x + Math.min(24, box.width / 2), y: box.y + box.height / 2 };
}

test.describe('on a computer', () => {
  test.beforeEach(async ({ page }) => openBoard(page));

  test('each window size takes its shared width', async ({ page }) => {
    const unit = await rem(page);
    await trigger(page, 'dialog').click();
    const panel = openPanel(page);
    await expect(panel).toBeVisible();
    expect(await panel.getAttribute('data-size')).toBe('read');
    // The layout width, not the scaled entrance box.
    const width = () => panel.evaluate(node => (node as HTMLElement).offsetWidth);
    expect(await width()).toBeCloseTo(44 * unit, 0);
    for (const [size, rems] of [['confirm', 28], ['form', 36], ['wide', 60], ['read', 44]] as const) {
      await panel.evaluate((node, value) => node.setAttribute('data-size', value), size);
      expect(await width(), size).toBeCloseTo(rems * unit, 0);
    }
    await page.keyboard.press('Escape');
    await expect(openPanel(page)).toHaveCount(0);
    await trigger(page, 'dialog', 'Wide dialog').click();
    await expect(openPanel(page)).toBeVisible();
    expect(await openPanel(page).getAttribute('data-size')).toBe('wide');
    expect(await openPanel(page).evaluate(node => (node as HTMLElement).offsetWidth)).toBeCloseTo(60 * unit, 0);
  });

  test('the four sheet forms sit where their form says', async ({ page }) => {
    const { width, height } = page.viewportSize()!;
    for (const form of ['bottom', 'end', 'responsive', 'phone'] as const) {
      await trigger(page, `sheet-${form}`).click();
      const panel = openPanel(page);
      await expect(panel).toBeVisible();
      await settled(panel);
      expect(await panel.getAttribute('data-form')).toBe(form);
      const box = (await panel.boundingBox())!;
      if (form === 'bottom') {
        expect(box.y + box.height).toBeCloseTo(height, 0);
        expect(box.width).toBeCloseTo(width, 0);
      } else if (form === 'phone') {
        // Above the phone width it keeps the centred window form.
        expect(box.y).toBeGreaterThan(1);
        expect(box.y + box.height).toBeLessThan(height - 1);
        expect(box.x + box.width / 2).toBeCloseTo(width / 2, 0);
      } else {
        expect(box.x + box.width).toBeCloseTo(width, 0);
        expect(box.y).toBeCloseTo(0, 0);
        expect(box.height).toBeCloseTo(height, 0);
      }
      await page.keyboard.press('Escape');
      await expect(openPanel(page)).toHaveCount(0);
    }
  });

  test('a notification over an open window stays in reach, and leaving it keeps the window', async ({ page }) => {
    await trigger(page, 'dialog').click();
    const panel = openPanel(page);
    await expect(panel).toBeVisible();
    const send = panel.getByRole('button', { name: 'Information example', exact: true }).first();
    await send.click();
    const notice = page.locator('[data-sonner-toast]').first();
    await expect(notice).toBeVisible();
    await settled(notice);
    // Nothing of the window or its shade sits over the notification.
    const box = (await notice.boundingBox())!;
    const onTop = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-sonner-toast]'), { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    expect(onTop).toBe(true);
    // The shortcut moves focus into the notifications while the window stays open.
    await send.focus();
    await page.keyboard.press('Alt+KeyT');
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-sonner-toaster]'))).toBe(true);
    await expect(panel).toBeVisible();
    // Escape leaves the notifications for the window, without closing it.
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.bt-surface-panel[data-state="open"]'))).toBe(true);
    await expect(panel).toBeVisible();
    // Pressing the notification does not close the window under it.
    await notice.click({ position: { x: 12, y: 12 } });
    await expect(panel).toBeVisible();
  });

  test('opening and closing a window keeps the page where it was', async ({ page }) => {
    // Held by element: an open window hides the page behind it from role queries.
    const open = (await trigger(page, 'dialog').elementHandle())!;
    await open.evaluate(node => node.scrollIntoView({ block: 'center' }));
    const before = (await open.boundingBox())!;
    const scrolled = await page.evaluate(() => window.scrollY + (document.querySelector('main')?.scrollTop ?? 0));
    expect(scrolled, 'the page is scrolled before the window opens').toBeGreaterThan(0);
    await open.click();
    await expect(openPanel(page)).toBeVisible();
    await settled(openPanel(page));
    const during = (await open.boundingBox())!;
    expect(during.y).toBeCloseTo(before.y, 0);
    expect(during.x).toBeCloseTo(before.x, 0);
    await page.keyboard.press('Escape');
    await expect(openPanel(page)).toHaveCount(0);
    const after = (await open.boundingBox())!;
    expect(after.y).toBeCloseTo(before.y, 0);
    expect(after.x).toBeCloseTo(before.x, 0);
  });
});

test.describe('on a phone', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Real touch input is sent through Chromium only');

  test('a sheet follows the finger one to one and comes back from a slow short drag', async ({ browser, baseURL }) => {
    const { context, page, cdp } = await phoneBoard(browser, baseURL);
    const panel = await openSheet(page, 'sheet-bottom');
    const from = await titlePoint(panel);
    // Well short of a quarter of the sheet.
    const distance = Math.round(Math.min(80, (await panel.boundingBox())!.height * 0.15));
    await drag(page, cdp, from, 0, distance, { release: false });
    expect(await panel.getAttribute('data-bt-dragging')).not.toBeNull();
    const held = await offset(panel);
    expect(held.y).toBeCloseTo(distance, 0);
    expect(held.x).toBe(0);
    // Held still, then let go: short and slow, so it returns.
    await page.waitForTimeout(200);
    await touch(cdp, 'touchEnd');
    await cameBack(panel);
    await expect(panel).toHaveAttribute('data-state', 'open');
    await context.close();
  });

  test('a sheet closes once dragged past a quarter of its height', async ({ browser, baseURL }) => {
    const { context, page, cdp } = await phoneBoard(browser, baseURL);
    const panel = await openSheet(page, 'sheet-bottom');
    const size = (await panel.boundingBox())!.height;
    await drag(page, cdp, await titlePoint(panel), 0, size * 0.35, { steps: 14, hold: 200 });
    await expect(openPanel(page)).toHaveCount(0);
    await context.close();
  });

  test('a quick short flick closes a sheet', async ({ browser, baseURL }) => {
    const { context, page, cdp } = await phoneBoard(browser, baseURL);
    const panel = await openSheet(page, 'sheet-bottom');
    const size = (await panel.boundingBox())!.height;
    const distance = Math.min(60, size * 0.15);
    await drag(page, cdp, await titlePoint(panel), 0, distance, { steps: 4, pause: 0 });
    await expect(openPanel(page)).toHaveCount(0);
    await context.close();
  });

  test('a drag the wrong way meets rising friction, then the sheet comes back', async ({ browser, baseURL }) => {
    const { context, page, cdp } = await phoneBoard(browser, baseURL);
    const panel = await openSheet(page, 'sheet-bottom');
    const from = await titlePoint(panel);
    await drag(page, cdp, from, 0, -100, { release: false });
    const short = -(await offset(panel)).y;
    await touch(cdp, 'touchMove', { x: from.x, y: from.y - 200 });
    const long = -(await offset(panel)).y;
    // It moves, but less than the finger, and each extra step gives less.
    expect(short).toBeGreaterThan(5);
    expect(short).toBeLessThan(100);
    expect(long).toBeGreaterThan(short);
    expect(long - short).toBeLessThan(short);
    await touch(cdp, 'touchEnd');
    await cameBack(panel);
    await expect(panel).toHaveAttribute('data-state', 'open');
    await context.close();
  });

  test('every sheet form closes with a drag toward its own edge', async ({ browser, baseURL }) => {
    const { context, page, cdp } = await phoneBoard(browser, baseURL);
    for (const form of ['bottom', 'end', 'responsive', 'phone'] as const) {
      const panel = await openSheet(page, `sheet-${form}`);
      const box = (await panel.boundingBox())!;
      const toEnd = form === 'end';
      await drag(page, cdp, await titlePoint(panel), toEnd ? box.width * 0.4 : 0, toEnd ? 0 : box.height * 0.4, { steps: 14, hold: 200 });
      await expect(openPanel(page), form).toHaveCount(0);
      await page.waitForTimeout(300);
    }
    await context.close();
  });

  test('a scrolled sheet body scrolls first instead of moving the sheet', async ({ browser, baseURL }) => {
    const { context, page, cdp } = await phoneBoard(browser, baseURL);
    const panel = await openSheet(page, 'sheet-bottom');
    const body = panel.locator('.bt-surface-body');
    // A short body, so its content scrolls on any phone.
    await body.evaluate(node => { (node as HTMLElement).style.maxBlockSize = '8rem'; });
    await body.evaluate(node => { node.scrollTop = 60; });
    const start = await body.evaluate(node => node.scrollTop);
    expect(start).toBeGreaterThan(30);
    const box = (await body.boundingBox())!;
    await drag(page, cdp, { x: box.x + box.width / 2, y: box.y + 20 }, 0, 80, { release: false });
    expect(await panel.getAttribute('data-bt-dragging')).toBeNull();
    expect((await offset(panel)).y).toBe(0);
    await touch(cdp, 'touchEnd');
    // The finger scrolled the body back toward its top instead.
    await expect.poll(() => body.evaluate(node => node.scrollTop)).toBeLessThan(start);
    await expect(panel).toHaveAttribute('data-state', 'open');
    await context.close();
  });

  test('a nested window drags on its own and the sheet under it stays put', async ({ browser, baseURL }) => {
    const { context, page, cdp } = await phoneBoard(browser, baseURL);
    await openSheet(page, 'sheet-bottom');
    const sheet = page.locator('.bt-surface-panel[data-form="bottom"][data-state="open"]');
    await sheet.getByRole('button', { name: 'Open a nested window', exact: true }).click();
    const nested = page.locator('.bt-surface-panel[data-state="open"]:not([data-form])');
    await expect(nested).toBeVisible();
    await settled(nested);
    await touchReady(nested);
    const from = await titlePoint(nested);
    await drag(page, cdp, from, 0, 60, { release: false });
    expect((await offset(nested)).y).toBeCloseTo(60, 0);
    expect(await offset(sheet)).toEqual({ x: 0, y: 0 });
    expect(await sheet.getAttribute('data-bt-dragging')).toBeNull();
    // Held still before letting go, so the release is not a flick and the window comes back.
    await page.waitForTimeout(200);
    await touch(cdp, 'touchEnd');
    // Fully home before the next drag, so that drag starts on the window and not where it was passing through.
    await cameBack(nested);
    const size = (await nested.boundingBox())!.height;
    await drag(page, cdp, await titlePoint(nested), 0, size * 0.4, { steps: 14, hold: 200 });
    await expect(nested).toHaveCount(0);
    await expect(sheet).toHaveAttribute('data-state', 'open');
    expect(await offset(sheet)).toEqual({ x: 0, y: 0 });
    await context.close();
  });

  test('a phone sheet keeps its last action inside its edge', async ({ browser, baseURL }) => {
    const { context, page } = await phoneBoard(browser, baseURL);
    for (const form of ['bottom', 'responsive', 'phone'] as const) {
      const panel = await openSheet(page, `sheet-${form}`);
      const body = panel.locator('.bt-surface-body');
      await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
      const last = panel.getByRole('button', { name: 'Close', exact: true }).last();
      const action = (await last.boundingBox())!, edge = (await panel.boundingBox())!, region = (await body.boundingBox())!;
      const height = page.viewportSize()!.height;
      expect(action.y + action.height, form).toBeLessThanOrEqual(region.y + region.height + 1);
      expect(action.y + action.height, form).toBeLessThanOrEqual(edge.y + edge.height);
      expect(action.y + action.height, form).toBeLessThanOrEqual(height);
      await page.keyboard.press('Escape');
      await expect(openPanel(page)).toHaveCount(0);
    }
    await context.close();
  });
});
