import { chromium, expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

/**
 * Still pictures of the watch model from its render stage: the front and three-quarter views kept
 * as the viewer's fallback pictures, and the emblem kept for the header. Each view is pictured as
 * the element on screen and as the canvas itself, which keeps a transparent background.
 */
const VIEWS = [
  { name: 'watch-front', query: 'angle=front' },
  { name: 'watch-three-quarter', query: 'angle=three-quarter' },
  { name: 'logo-emblem', query: 'view=emblem' },
] as const;

test.describe('watch model stills', () => {
  test.beforeEach(({ browserName }, info) => {
    test.skip(browserName !== 'chromium' || info.project.name !== 'desktop-chromium', 'pictured once, from the desktop run');
  });
  test.setTimeout(180_000);

  for (const view of VIEWS) {
    test(`${view.name} still`, async ({ baseURL }, info) => {
      // WebGL in a headless browser on a runner draws through the software renderer.
      const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
      const context = await browser.newContext({ baseURL, viewport: { width: 1200, height: 1200 }, deviceScaleFactor: 2, colorScheme: 'light' });
      const page = await context.newPage();
      try {
        const answer = await page.goto(`/internal/watch3d?${view.query}`);
        test.skip(answer?.status() === 404, 'the render stage is not on this stack');
        const stage = page.locator('.bt-watch3d[data-ready="true"]').first();
        await expect(stage).toBeVisible({ timeout: 120_000 });
        await page.waitForTimeout(1_000);

        const shot = info.outputPath(`${view.name}.png`);
        await stage.screenshot({ path: shot, animations: 'disabled' });
        await info.attach(view.name, { path: shot, contentType: 'image/png' });

        const data = await page.evaluate(() => document.querySelector<HTMLCanvasElement>('.bt-watch3d canvas')?.toDataURL('image/png') ?? '');
        if (data.startsWith('data:image/png;base64,')) {
          const clear = info.outputPath(`${view.name}-transparent.png`);
          await writeFile(clear, Buffer.from(data.slice('data:image/png;base64,'.length), 'base64'));
          await info.attach(`${view.name}-transparent`, { path: clear, contentType: 'image/png' });
        }
      } finally {
        await context.close();
        await browser.close();
      }
    });
  }
});
