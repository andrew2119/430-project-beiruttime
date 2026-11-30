import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFocusIndicator } from '../helpers/focus-indicator';

/**
 * The Sale type picker on Watches keeps its focus ring while its options load,
 * and keeps the same button when they arrive.
 */

const SIZES = [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844 }] as const;
const COPY = {
  en: { picker: /^Sale type: /, refine: 'Refine your search' },
  ar: { picker: /^نوع البيع: /, refine: 'تخصيص البحث' },
} as const;

async function tabTo(page: Page, target: Locator) {
  for (let step = 0; step < 60; step++) {
    await page.keyboard.press('Tab');
    if (await target.evaluateAll(nodes => nodes.some(node => node === document.activeElement))) return;
  }
  throw new Error('Tab never reached the control.');
}

for (const locale of ['en', 'ar'] as const) for (const size of SIZES) {
  test(`a focused picker keeps its ring while its options load: ${locale} ${size.name}`, async ({ browser, baseURL }, info) => {
    const context = await browser.newContext({ baseURL, viewport: { width: size.width, height: size.height } });
    const page = await context.newPage(), t = COPY[locale];
    const ring = () => page.evaluate(readFocusIndicator, undefined);
    const picture = async (state: string) => {
      const path = info.outputPath(`picker-${state}-${locale}-${size.name}.png`);
      await page.screenshot({ path, animations: 'disabled' });
      await info.attach(`picker-${state}-${locale}-${size.name}`, { path, contentType: 'image/png' });
    };
    await page.goto(`/${locale}/watches`);
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    if (size.width < 800) {
      await tabTo(page, page.getByRole('button', { name: t.refine, exact: true }));
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.waitForLoadState('networkidle');
    }
    // Every script asked for from here on is held, so the options stay in flight.
    let release!: () => void;
    const arrival = new Promise<void>(resolve => { release = resolve; });
    await page.route(/\.js(\?|$)/, async route => { await arrival; await route.continue(); });
    const picker = page.getByRole('combobox', { name: t.picker });
    await tabTo(page, picker);
    await expect(picker).toHaveAttribute('aria-busy', 'true');
    await picture('loading');
    const loading = (await ring())!;
    expect(loading.focusVisible, loading.element).toBe(true);
    expect(loading.ratio, JSON.stringify(loading)).toBeGreaterThanOrEqual(3);
    const button = (await picker.elementHandle())!;
    release();
    await expect(picker).not.toHaveAttribute('aria-busy', 'true');
    await picture('ready');
    expect(await button.evaluate(node => node.isConnected && node === document.activeElement), 'the focused button is still the same one').toBe(true);
    const ready = (await button.evaluate(readFocusIndicator))!;
    expect(ready.focusVisible, ready.element).toBe(true);
    expect(ready.ratio, JSON.stringify(ready)).toBeGreaterThanOrEqual(3);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listbox')).toBeVisible();
    await picture('open');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect.poll(() => picker.evaluate(node => node === document.activeElement), 'focus returns to the picker').toBe(true);
    await expect.poll(async () => (await ring())!.ratio, 'the ring returns with it').toBeGreaterThanOrEqual(3);
    await context.close();
  });
}
