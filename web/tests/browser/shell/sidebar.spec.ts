import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * The desktop rail at 1440x900, measured against the sidebar recipe:
 * a 14rem rail with 12px padding and 16px between blocks, 36px destination rows 2px apart,
 * 10px uppercase group labels, a 1.25rem icon slot holding a 1rem glyph,
 * and a footer of 28px rows under a top rule.
 * Arabic mirrors the same measures to the right edge.
 */

const px = (value: string) => Number.parseFloat(value);

async function styleOf(locator: Locator, ...names: string[]) {
  return locator.evaluate((node, keys) => {
    const style = getComputedStyle(node);
    return Object.fromEntries(keys.map(key => [key, style.getPropertyValue(key)]));
  }, names);
}

async function open(page: Page, locale: 'en' | 'ar') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/${locale}/watches`);
  await expect(page.locator('.bt-shell-rail')).toBeVisible();
}

for (const locale of ['en', 'ar'] as const) {
  test.describe(`desktop rail in ${locale}`, () => {
    test('the rail keeps its width, padding, block gap and edge', async ({ page }) => {
      await open(page, locale);
      const rail = page.locator('.bt-shell-rail');
      const box = (await rail.boundingBox())!;
      expect(box.width).toBeCloseTo(224, 0);
      const style = await styleOf(rail, 'padding-top', 'padding-left', 'row-gap', 'isolation', 'overflow-y');
      expect(px(style['padding-top'])).toBe(12);
      expect(px(style['padding-left'])).toBe(12);
      expect(px(style['row-gap'])).toBe(16);
      expect(style.isolation).toBe('isolate');
      expect(style['overflow-y']).toBe('auto');
      const shell = await styleOf(page.locator('.bt-shell'), 'column-gap', 'padding-top');
      expect(px(shell['column-gap'])).toBe(14);
      expect(px(shell['padding-top'])).toBe(16);
      const viewport = page.viewportSize()!;
      if (locale === 'ar') expect(viewport.width - (box.x + box.width)).toBeCloseTo(16, 0);
      else expect(box.x).toBeCloseTo(16, 0);
    });

    test('the brand mark leads the rail and goes to Watches', async ({ page }) => {
      await open(page, locale);
      const brand = page.locator('.bt-shell-rail .bt-shell-brand');
      await expect(brand).toHaveAttribute('href', `/${locale}/watches`);
      const style = await styleOf(brand, 'font-size', 'font-weight', 'padding-top', 'padding-inline-start');
      expect(px(style['font-size'])).toBe(14);
      expect(style['font-weight']).toBe('600');
      expect(px(style['padding-top'])).toBe(4);
      expect(px(style['padding-inline-start'])).toBe(6);
      const rail = (await page.locator('.bt-shell-rail').boundingBox())!;
      const mark = (await brand.boundingBox())!;
      expect(mark.y - rail.y).toBeLessThanOrEqual(16);
    });

    test('destination rows keep 36px, 2px apart, with one current row', async ({ page }) => {
      await open(page, locale);
      const rows = page.locator('.bt-shell-rail .bt-shell-navigation .bt-destination');
      const count = await rows.count();
      expect(count).toBeGreaterThan(1);
      const boxes = await rows.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON() as DOMRect));
      for (const box of boxes) expect(box.height).toBeCloseTo(36, 0);
      const group = page.locator('.bt-shell-rail .bt-navigation-rows').first();
      const pair = await group.locator('.bt-destination').evaluateAll(nodes => nodes.slice(0, 2).map(node => node.getBoundingClientRect().toJSON() as DOMRect));
      if (pair.length === 2) expect(pair[1].top - pair[0].bottom).toBeCloseTo(2, 0);
      const style = await styleOf(rows.first(), 'font-size', 'column-gap', 'padding-top', 'padding-left', 'border-top-left-radius');
      expect(px(style['font-size'])).toBe(14);
      expect(px(style['column-gap'])).toBe(10);
      expect(px(style['padding-top'])).toBe(8);
      expect(px(style['padding-left'])).toBe(10);
      expect(px(style['border-top-left-radius'])).toBeGreaterThan(0);
      const current = page.locator('.bt-shell-rail .bt-shell-navigation [aria-current="page"]');
      await expect(current).toHaveCount(1);
      // The current mark sits on the row itself, and the current row may be the first one.
      const plain = page.locator('.bt-shell-rail .bt-shell-navigation .bt-destination:not([aria-current])').first();
      const resting = await styleOf(plain, 'font-weight', 'background-color');
      const active = await styleOf(current, 'font-weight', 'background-color');
      expect(active['font-weight']).toBe('500');
      expect(resting['font-weight']).toBe('400');
      expect(active['background-color']).not.toBe(resting['background-color']);
    });

    test(locale === 'ar' ? 'group labels are small and never spaced apart or recased' : 'group labels are small, uppercase and tracked', async ({ page }) => {
      await open(page, locale);
      const label = page.locator('.bt-shell-rail .bt-navigation-heading').first();
      const style = await styleOf(label, 'font-size', 'font-weight', 'text-transform', 'letter-spacing', 'padding-bottom', 'padding-left');
      expect(px(style['font-size'])).toBe(10);
      expect(style['font-weight']).toBe('600');
      expect(style['text-transform']).toBe(locale === 'ar' ? 'none' : 'uppercase');
      if (locale === 'ar') expect(['normal', '0px']).toContain(style['letter-spacing']);
      else expect(px(style['letter-spacing'])).toBeCloseTo(1, 1);
      expect(px(style['padding-bottom'])).toBe(6);
      expect(px(style['padding-left'])).toBe(8);
    });

    test('every rail icon sits in a 1.25rem slot with a 1rem glyph from one stroke set', async ({ page }) => {
      await open(page, locale);
      const slots = page.locator('.bt-shell-rail .bt-shell-navigation .bt-nav-icon');
      // The current row's glyph turns once as the page opens, so it is measured at rest.
      await slots.evaluateAll(nodes => Promise.all(nodes
        .flatMap(node => node.querySelector('svg')!.getAnimations())
        .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
        .map(animation => animation.finished.catch(() => undefined))));
      const sizes = await slots.evaluateAll(nodes => nodes.map(node => {
        const slot = node.getBoundingClientRect(), glyph = node.querySelector('svg')!.getBoundingClientRect();
        return { slot: [slot.width, slot.height], glyph: [glyph.width, glyph.height], stroke: getComputedStyle(node.querySelector('svg')!).fill };
      }));
      for (const size of sizes) {
        expect(size.slot).toEqual([20, 20]);
        expect(size.glyph).toEqual([16, 16]);
        expect(size.stroke).toBe('none');
      }
    });

    test('the footer holds a rule, the profile row and 28px rows', async ({ page }) => {
      await open(page, locale);
      const footer = page.locator('.bt-shell-rail .bt-shell-profile');
      const style = await styleOf(footer, 'padding-top', 'row-gap', 'border-top-width');
      expect(px(style['padding-top'])).toBe(10);
      expect(px(style['row-gap'])).toBe(4);
      expect(px(style['border-top-width'])).toBeGreaterThan(0);
      const identity = footer.locator('.bt-profile-identity');
      const avatar = (await identity.locator('.bt-avatar').boundingBox())!;
      expect([avatar.width, avatar.height]).toEqual([28, 28]);
      expect(px((await styleOf(identity.locator('.bt-profile-name'), 'font-size'))['font-size'])).toBe(12);
      expect(px((await styleOf(identity.locator('.bt-profile-detail'), 'font-size'))['font-size'])).toBe(10);
      // PR 413 raised the settings action to the small raised size; the theme options stay 28px.
      const settings = (await identity.locator('.bt-profile-action').boundingBox())!;
      expect([settings.width, settings.height]).toEqual([32, 32]);
      for (const button of await identity.locator('.bt-theme-switch .bt-segment-item').all()) {
        const box = (await button.boundingBox())!;
        expect([box.width, box.height]).toEqual([28, 28]);
      }
      const rows = footer.locator('.bt-destination-foot');
      expect(await rows.count()).toBeGreaterThanOrEqual(2);
      for (const row of await rows.all()) {
        const box = (await row.boundingBox())!;
        expect(box.height).toBeCloseTo(28, 0);
        const rowStyle = await styleOf(row, 'font-size', 'padding-top', 'padding-left');
        expect(px(rowStyle['font-size'])).toBe(12);
        expect(px(rowStyle['padding-top'])).toBe(6);
        expect(px(rowStyle['padding-left'])).toBe(10);
        const glyph = (await row.locator('svg').first().boundingBox())!;
        expect([glyph.width, glyph.height]).toEqual([16, 16]);
      }
    });

    test('the language row is a footer row and has no gradient anywhere in the rail', async ({ page }) => {
      await open(page, locale);
      const language = page.locator('.bt-shell-rail .bt-shell-profile').getByRole('button', { name: locale === 'en' ? 'العربية' : 'English' });
      await expect(language).toBeVisible();
      expect((await language.boundingBox())!.height).toBeCloseTo(28, 0);
      const gradients = await page.locator('.bt-shell-rail, .bt-shell-rail *').evaluateAll(nodes => nodes.filter(node => getComputedStyle(node).backgroundImage.includes('gradient')).length);
      expect(gradients).toBe(0);
    });

    test('the desktop rail has no collapse control', async ({ page }) => {
      await open(page, locale);
      await expect(page.locator('.bt-shell-rail [aria-expanded]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /open navigation|افتح قائمة التنقل/i })).toBeHidden();
    });
  });
}

test('switching to Arabic mirrors the rail to the right at the same measures', async ({ page }) => {
  await open(page, 'en');
  const before = (await page.locator('.bt-shell-rail').boundingBox())!;
  await page.locator('.bt-shell-rail').getByRole('button', { name: 'العربية' }).click();
  await expect(page).toHaveURL(/\/ar\/watches$/);
  await expect(page.locator('.bt-shell')).toHaveAttribute('dir', 'rtl');
  const after = (await page.locator('.bt-shell-rail').boundingBox())!;
  expect(after.width).toBeCloseTo(before.width, 0);
  expect(after.x).toBeCloseTo(1440 - before.x - before.width, 0);
});
