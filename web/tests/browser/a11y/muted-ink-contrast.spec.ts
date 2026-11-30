import { expect, test, type Page } from '@playwright/test';

/**
 * Small muted text reads 4.5:1 or better on every ground it is drawn on, in
 * both themes: the page canvas, the page background, a card and the muted
 * wash. Descriptions, captions, micro text and group labels all use the muted
 * ink, and the page scan does not reach every state they appear in, so the
 * pairs are measured here directly from the theme tokens, drawn the way the
 * browser draws them.
 */

const THEMES = ['light', 'dark'] as const;
const INK = '--bt-muted-foreground';
const GROUNDS = ['--bt-canvas', '--bt-background', '--bt-card', '--bt-muted'] as const;

async function ratios(page: Page) {
  return page.evaluate(({ ink, grounds }) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const root = getComputedStyle(document.documentElement);
    const paint = (...layers: string[]) => {
      context.fillStyle = 'white';
      context.fillRect(0, 0, 1, 1);
      for (const layer of layers) { context.fillStyle = root.getPropertyValue(layer).trim(); context.fillRect(0, 0, 1, 1); }
      return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
    };
    const luminance = (rgb: number[]) => rgb.map(value => {
      const c = value / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index], 0);
    return Object.fromEntries(grounds.map(ground => {
      const levels = [luminance(paint(ground, ink)), luminance(paint(ground))];
      return [ground, (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05)];
    }));
  }, { ink: INK, grounds: [...GROUNDS] });
}

for (const theme of THEMES) test(`${theme}: muted text reads 4.5:1 on every ground`, async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
  await page.goto('/en/watches');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const measured = await ratios(page);
  for (const ground of GROUNDS) expect(measured[ground], `${theme} muted text on ${ground}`).toBeGreaterThanOrEqual(4.5);
});
