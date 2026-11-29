import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * The shared card parts, measured on the parts proof page against the card recipe:
 * card padding 16px by 20px (12px by 16px on a phone), one ring and no border on every card,
 * a 15px heavy card title, a 13px description at line height 1.4,
 * labelled rows at least 22px tall with 12px labels, a 20px chip with its 6px dot,
 * a 32px raised neutral "Clear all", an image placeholder that fills its frame,
 * short middle-truncated values that keep their own width at the start edge,
 * and a figure that does not move when its digits start rolling.
 * Every check runs in both reading directions and both themes.
 */

const px = (value: string) => Number.parseFloat(value);
const phoneWidth = 850;

async function styleOf(locator: Locator, ...names: string[]) {
  return locator.evaluate((node, keys) => {
    const style = getComputedStyle(node);
    return Object.fromEntries(keys.map(key => [key, style.getPropertyValue(key)]));
  }, names);
}

async function open(page: Page, locale: 'en' | 'ar', theme: 'light' | 'dark', data = 'demo') {
  await page.emulateMedia({ colorScheme: theme });
  const origin = new URL(test.info().project.use.baseURL ?? 'http://localhost:3000').origin;
  await page.context().addCookies([{ name: 'bt-theme', value: theme, url: origin }]);
  await page.goto(`/${locale}/s3c-proof/parts?data=${data}`);
  await expect(page.locator('main .bt-card').first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => true));
}

const phone = (page: Page) => page.viewportSize()!.width <= phoneWidth;

for (const locale of ['en', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`card parts in ${locale}, ${theme}`, () => {
      test('cards keep the recipe padding and draw one ring with no border', async ({ page }) => {
        await open(page, locale, theme);
        const first = await styleOf(page.locator('main .bt-card').first(), 'padding-top', 'padding-bottom', 'padding-inline-start', 'padding-inline-end');
        const [block, inline] = phone(page) ? [12, 16] : [16, 20];
        expect(px(first['padding-top'])).toBe(block);
        expect(px(first['padding-bottom'])).toBe(block);
        expect(px(first['padding-inline-start'])).toBe(inline);
        expect(px(first['padding-inline-end'])).toBe(inline);
        const cards = await page.locator('main .bt-card').evaluateAll(nodes => nodes.map(node => {
          const style = getComputedStyle(node);
          return { border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(Number.parseFloat), ring: style.boxShadow };
        }));
        expect(cards.length).toBeGreaterThan(3);
        for (const card of cards) {
          expect(card.border).toEqual([0, 0, 0, 0]);
          expect(card.ring).not.toBe('none');
          expect(card.ring.split(/,(?![^(]*\))/).length).toBe(1);
        }
      });

      test('the card title is 15px heavy and the description 13px at 1.4', async ({ page }) => {
        await open(page, locale, theme);
        const title = await styleOf(page.locator('.bt-card-head .bt-card-title').first(), 'font-size', 'font-weight');
        expect(px(title['font-size'])).toBe(15);
        expect(title['font-weight']).toBe('750');
        const description = await styleOf(page.locator('.bt-card-head .bt-card-description').first(), 'font-size', 'line-height');
        expect(px(description['font-size'])).toBe(13);
        expect(px(description['line-height'])).toBeCloseTo(13 * 1.4, 1);
      });

      test('labelled rows are at least 22px tall with 12px labels', async ({ page }) => {
        await open(page, locale, theme);
        const rows = page.locator('.bt-fact');
        expect(await rows.count()).toBeGreaterThan(1);
        const heights = await rows.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
        for (const height of heights) expect(height).toBeGreaterThanOrEqual(22);
        expect(px((await styleOf(rows.first(), 'min-height'))['min-height'])).toBe(22);
        const labels = await page.locator('.bt-fact-label').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fontSize));
        for (const size of labels) expect(px(size)).toBe(12);
      });

      test('a chip is one 12px line, 20px tall, with a 6px round dot', async ({ page }) => {
        await open(page, locale, theme);
        const chip = page.locator('.bt-badge').filter({ has: page.locator('.bt-badge-dot') }).first();
        const box = (await chip.boundingBox())!;
        expect(box.height).toBeCloseTo(20, 0);
        const style = await styleOf(chip, 'font-size', 'white-space', 'border-top-width');
        expect(px(style['font-size'])).toBe(12);
        expect(style['white-space']).toBe('nowrap');
        expect(px(style['border-top-width'])).toBe(0);
        const dot = (await chip.locator('.bt-badge-dot').boundingBox())!;
        expect([dot.width, dot.height]).toEqual([6, 6]);
      });

      test('"Clear all" is a 32px raised neutral button', async ({ page }) => {
        await open(page, locale, theme);
        const clear = page.locator('.bt-filter-clear[data-show] button');
        await expect(clear).toBeVisible();
        await expect(clear).toHaveClass(/pg-chonk-neutral/);
        const box = (await clear.boundingBox())!;
        if (phone(page)) expect(box.height).toBeGreaterThanOrEqual(32);
        else expect(box.height).toBeCloseTo(32, 0);
      });

      test('an image placeholder fills its frame', async ({ page }) => {
        await open(page, locale, theme);
        const fill = page.locator('.bt-image-frame[data-fill]').first();
        const frame = (await fill.locator('xpath=..').boundingBox())!;
        const drawn = (await fill.boundingBox())!;
        const placeholder = (await fill.locator('.bt-image-placeholder').boundingBox())!;
        for (const box of [drawn, placeholder]) {
          expect(box.x).toBeCloseTo(frame.x, 0);
          expect(box.y).toBeCloseTo(frame.y, 0);
          expect(box.width).toBeCloseTo(frame.width, 0);
          expect(box.height).toBeCloseTo(frame.height, 0);
        }
      });

      test('a figure keeps its place when its digits take over and roll', async ({ page }) => {
        test.skip(locale === 'ar', 'Arabic figures stay still text');
        await open(page, locale, theme);
        const card = page.locator('main .bt-card').filter({ has: page.locator('.bt-number-flow') }).first();
        const figure = card.locator('.bt-number-flow').first();
        await expect(figure).toHaveJSProperty('tagName', 'SPAN');
        const still = (await figure.boundingBox())!;
        await card.getByRole('button', { name: '+1,250' }).click();
        await expect(card.locator('number-flow-react.bt-number-flow').first()).toBeAttached({ timeout: 10_000 });
        const rolling = (await card.locator('.bt-number-flow').first().boundingBox())!;
        expect(rolling.y).toBeCloseTo(still.y, 0);
        expect(rolling.height).toBeCloseTo(still.height, 0);
        expect(rolling.x).toBeCloseTo(still.x, 0);
      });

      test('a short middle-truncated value keeps its own width at the start edge', async ({ page }) => {
        await open(page, locale, theme, 'worst');
        const value = page.locator('.bt-middle-truncate').filter({ hasText: 'jo@b.co' }).first();
        await expect(value).toBeVisible();
        expect((await styleOf(value, 'justify-self'))['justify-self']).toBe('start');
        const own = (await value.boundingBox())!;
        const column = (await value.locator('xpath=..').boundingBox())!;
        expect(own.width).toBeLessThan(column.width / 2);
        if (locale === 'ar') expect(column.x + column.width - (own.x + own.width)).toBeCloseTo(0, 0);
        else expect(own.x - column.x).toBeCloseTo(0, 0);
      });
    });
  }
}
