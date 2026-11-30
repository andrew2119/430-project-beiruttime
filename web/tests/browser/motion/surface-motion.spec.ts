import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * Shared surfaces on the component board: a window opens on the overlay step
 * and closes as a fade on the fast step; a pop-up opens on the pop-up step and
 * closes in place, keeping its open shape. Under reduced motion nothing moves:
 * each surface only fades, on the fast step.
 */

type Pacing = { state: string | null; duration: string; easing: string; transform: string; opacity: number };

declare global {
  interface Window { __surfacePacing?: Pacing[] }
}

const BOARD = '/internal/components';
const reduced = (page: Page) => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
const seconds = (value: string) => value.split(',').map(part => Number.parseFloat(part) * (part.trim().endsWith('ms') ? 0.001 : 1));

/** Records each surface's pacing the moment its open or closed state is set. */
async function watchPacing(page: Page, selector: string) {
  await page.evaluate(target => {
    window.__surfacePacing = [];
    new MutationObserver(records => {
      for (const record of records) {
        const node = record.target as HTMLElement;
        if (!node.matches(target)) continue;
        const style = getComputedStyle(node);
        window.__surfacePacing!.push({ state: node.getAttribute('data-state'), duration: style.transitionDuration, easing: style.transitionTimingFunction, transform: style.transform, opacity: Number(style.opacity) });
      }
    }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-state'] });
  }, selector);
}

const pacing = (page: Page) => page.evaluate(() => window.__surfacePacing ?? []);
const rest = (surface: Locator) => surface.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => undefined))).then(() => getComputedStyle(node).transitionDuration));

test.beforeEach(async ({ page }) => {
  await page.goto(BOARD);
  await expect(page.locator('section[data-component="dialog"]')).toBeVisible();
});

test('a window opens on the overlay step and closes as a fade on the fast step', async ({ page }) => {
  const still = await reduced(page);
  await watchPacing(page, '.bt-window');
  await page.locator('section[data-component="dialog"]').getByRole('button', { name: 'Open', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const panel = page.locator('.bt-window[data-state="open"]');
  const open = seconds(await rest(panel));
  if (still) for (const value of open) expect(value).toBeCloseTo(0.15, 3);
  else for (const value of open) expect(value).toBeCloseTo(0.3, 3);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const closing = (await pacing(page)).filter(entry => entry.state === 'closed');
  expect(closing.length).toBeGreaterThan(0);
  for (const value of seconds(closing[0].duration)) expect(value).toBeCloseTo(0.15, 3);
  if (!still) expect(closing[0].easing).toContain('cubic-bezier(0.23, 1, 0.32, 1)');
});

test('a pop-up opens on the pop-up step and closes in place', async ({ page }) => {
  const still = await reduced(page);
  await watchPacing(page, '.bt-popover');
  await page.locator('section[data-component="popover"]').getByRole('button', { name: 'Watch details', exact: true }).click();
  const popup = page.locator('.bt-popover[data-state="open"]');
  await expect(popup).toBeVisible();
  const open = seconds(await rest(popup));
  for (const value of open) expect(value).toBeCloseTo(still ? 0.15 : 0.2, 3);
  await page.keyboard.press('Escape');
  await expect(page.locator('.bt-popover[data-state="open"]')).toHaveCount(0);
  const closing = (await pacing(page)).filter(entry => entry.state === 'closed');
  expect(closing.length).toBeGreaterThan(0);
  // A close keeps the open shape: no slide back toward the trigger.
  expect(closing[0].transform).toBe('none');
  for (const value of seconds(closing[0].duration)) expect(value).toBeCloseTo(0.15, 3);
});

test('a window that is a sheet on a phone opens as the wide form at 700px', async ({ page }) => {
  test.skip(await reduced(page), 'The wide form is a placement check; reduced motion has no travel to read');
  await page.setViewportSize({ width: 700, height: 900 });
  await page.locator('section[data-component="sheet-phone"]').getByRole('button', { name: 'Open', exact: true }).click();
  const panel = page.locator('.bt-sheet-phone[data-state="open"]');
  await expect(panel).toBeVisible();
  await rest(panel);
  // Above the phone width the window keeps its centred form, not a bottom sheet.
  const box = (await panel.boundingBox())!;
  expect(box.y + box.height).toBeLessThan(900 - 1);
  await page.keyboard.press('Escape');
});

/** Each surface's shade and panel, paced the moment their open or closed state is set. */
async function watchPair(page: Page) {
  await page.evaluate(() => {
    window.__surfacePacing = [];
    new MutationObserver(records => {
      for (const record of records) {
        const node = record.target as HTMLElement;
        if (!node.matches('.bt-shade, .bt-surface-panel')) continue;
        const style = getComputedStyle(node);
        window.__surfacePacing!.push({ state: `${node.matches('.bt-shade') ? 'shade' : 'panel'}:${node.getAttribute('data-state')}`, duration: style.transitionDuration, easing: style.transitionTimingFunction, transform: style.transform, opacity: Number(style.opacity) });
      }
    }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-state'] });
  });
}
const longest = (value: string) => Math.max(...seconds(value));

for (const [section, name, form] of [['dialog', 'Open', 'window'], ['sheet-bottom', 'Open', 'bottom sheet'], ['sheet-end', 'Open', 'end sheet']] as const) {
  test(`a ${form}'s shade arrives and leaves on the same step as the ${form}`, async ({ page }) => {
    await watchPair(page);
    await page.locator(`section[data-component="${section}"]`).getByRole('button', { name, exact: true }).first().click();
    const panel = page.locator('.bt-surface-panel[data-state="open"]');
    const shade = page.locator('.bt-shade[data-state="open"]');
    await expect(panel).toBeVisible();
    await expect(shade).toHaveCount(1);
    const opening = { panel: longest(await panel.evaluate(node => getComputedStyle(node).transitionDuration)), shade: longest(await shade.evaluate(node => getComputedStyle(node).transitionDuration)) };
    expect(opening.shade).toBeGreaterThan(0);
    expect(opening.shade).toBeCloseTo(opening.panel, 3);
    await rest(panel);
    await shade.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => undefined))));
    // Both have arrived together: the shade is fully drawn when the panel is.
    expect(await shade.evaluate(node => Number(getComputedStyle(node).opacity))).toBeCloseTo(1, 2);
    await page.keyboard.press('Escape');
    await expect(page.locator('.bt-surface-panel[data-state="open"]')).toHaveCount(0);
    const paced = await pacing(page);
    const shadeClose = paced.find(entry => entry.state === 'shade:closed');
    const panelClose = paced.find(entry => entry.state === 'panel:closed');
    expect(shadeClose, 'the shade starts its close').toBeDefined();
    expect(panelClose, 'the panel starts its close').toBeDefined();
    expect(longest(shadeClose!.duration)).toBeCloseTo(longest(panelClose!.duration), 3);
    expect(shadeClose!.easing.split(',')[0]).toBe(panelClose!.easing.split(',')[0]);
  });
}
