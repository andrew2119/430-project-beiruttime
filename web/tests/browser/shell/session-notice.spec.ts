import { test, expect, type Locator, type Page } from '@playwright/test';
import { answerWith } from '../fixtures/worst-case';

/**
 * When a session cannot be restored, the rail footer shows the shared error state
 * at the footer size, not at the size of a page-level card:
 * a two-column grid with a 16px mark and the copy beside it, a 12px medium line,
 * a 10px note, and one retry row spanning the footer at the 28px row height.
 * It draws flat on the rail, with no card surface, ring or centred text,
 * and Arabic mirrors the same measures.
 */

const px = (value: string) => Number.parseFloat(value);
const refresh = '/api/web/v1/identity/v1/accounts/refresh';

async function styleOf(locator: Locator, ...names: string[]) {
  return locator.evaluate((node, keys) => {
    const style = getComputedStyle(node);
    return Object.fromEntries(keys.map(key => [key, style.getPropertyValue(key)]));
  }, names);
}

async function open(page: Page, locale: 'en' | 'ar') {
  await answerWith(page, refresh, { error: { code: 'unavailable', request_id: '', details: {} } }, 503);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/${locale}/watches`);
  const notice = page.locator('.bt-shell-rail .bt-shell-profile .bt-state');
  await expect(notice).toBeVisible();
  return notice;
}

for (const locale of ['en', 'ar'] as const) {
  test.describe(`rail session notice in ${locale}`, () => {
    test('the notice draws flat on the rail as a mark and copy grid', async ({ page }) => {
      const notice = await open(page, locale);
      const style = await styleOf(notice, 'display', 'grid-template-columns', 'row-gap', 'column-gap', 'padding-top', 'padding-left', 'padding-right', 'padding-bottom', 'background-color', 'box-shadow', 'border-top-left-radius', 'text-align');
      expect(style.display).toBe('grid');
      expect(px(style['grid-template-columns'].split(' ')[0])).toBe(16);
      expect(px(style['row-gap'])).toBe(4);
      expect(px(style['column-gap'])).toBe(10);
      expect(px(style['padding-top'])).toBe(6);
      expect(px(style['padding-left'])).toBe(10);
      expect(px(style['padding-right'])).toBe(10);
      expect(px(style['padding-bottom'])).toBe(0);
      expect(style['background-color']).toBe('rgba(0, 0, 0, 0)');
      expect(style['box-shadow']).toBe('none');
      expect(px(style['border-top-left-radius'])).toBe(0);
      expect(style['text-align']).toBe('start');
      const rail = (await page.locator('.bt-shell-rail .bt-shell-profile').boundingBox())!;
      const box = (await notice.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(rail.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(rail.x + rail.width + 0.5);
    });

    test('the mark is a bare 16px glyph in the error ink', async ({ page }) => {
      const notice = await open(page, locale);
      const icon = notice.locator('.bt-state-icon');
      const box = (await icon.boundingBox())!;
      expect([box.width, box.height]).toEqual([16, 16]);
      const glyph = (await icon.locator('svg').boundingBox())!;
      expect([glyph.width, glyph.height]).toEqual([16, 16]);
      const style = await styleOf(icon, 'background-color', 'color', 'margin-top');
      expect(style['background-color']).toBe('rgba(0, 0, 0, 0)');
      expect(px(style['margin-top'])).toBe(0);
      const ink = await styleOf(notice, 'color');
      expect(style.color).not.toBe(ink.color);
    });

    test('the line is 12px medium and the note 10px, both from the start edge', async ({ page }) => {
      const notice = await open(page, locale);
      const title = await styleOf(notice.locator('.bt-state-title'), 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align');
      expect(px(title['font-size'])).toBe(12);
      expect(title['font-weight']).toBe('500');
      expect(px(title['line-height'])).toBe(16);
      expect(title['letter-spacing']).toBe('normal');
      expect(title['text-align']).toBe('start');
      const body = await styleOf(notice.locator('.bt-state-body'), 'font-size', 'line-height', 'margin-top', 'max-width', 'text-align');
      expect(px(body['font-size'])).toBe(10);
      expect(px(body['line-height'])).toBe(14);
      expect(px(body['margin-top'])).toBe(0);
      expect(body['max-width']).toBe('none');
      expect(body['text-align']).toBe('start');
    });

    test('one retry row spans the footer at the 28px row height', async ({ page }) => {
      const notice = await open(page, locale);
      const actions = notice.locator('.bt-state-actions');
      const style = await styleOf(actions, 'grid-column-start', 'grid-column-end', 'margin-top');
      expect(style['grid-column-start']).toBe('1');
      expect(style['grid-column-end']).toBe('-1');
      expect(px(style['margin-top'])).toBe(0);
      const retry = actions.getByRole('button');
      await expect(retry).toHaveCount(1);
      const row = (await retry.boundingBox())!;
      expect(row.height).toBeCloseTo(28, 0);
      const footer = (await page.locator('.bt-shell-rail .bt-shell-profile').boundingBox())!;
      expect(row.width).toBeCloseTo(footer.width, 0);
    });
  });
}
