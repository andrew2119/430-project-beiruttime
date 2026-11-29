import { test, type Page } from '@playwright/test';
import path from 'node:path';
import { scrolledScreenshot } from '../helpers/header-fold';

/**
 * Real-size captures of a page at rest.
 *
 * A shot is drawn at the device's own pixel density (a phone at three device
 * pixels to the CSS pixel gives a 1170 pixel wide picture), so what it shows is
 * what the screen shows. Shots go to test-results/shots/<project>/<name>.png,
 * one folder per browser and screen size, and are attached to the HTML report.
 *
 * `PLAYWRIGHT_SHOT_MASK=<selector>` masks a region that changed on purpose in
 * every shot and names the files `masked-<name>`, so a comparison still proves
 * the rest of the page is unchanged.
 */
export type ShotOptions = { fullPage?: boolean; scrolled?: boolean };

export async function shot(page: Page, name: string, { fullPage = false, scrolled = false }: ShotOptions = {}) {
  const info = test.info();
  const selector = process.env.PLAYWRIGHT_SHOT_MASK;
  const file = path.join(info.project.outputDir, 'shots', info.project.name, `${selector ? 'masked-' : ''}${name}.png`);
  const options = { path: file, fullPage, scale: 'device', caret: 'hide', mask: selector ? [page.locator(selector)] : undefined } as const;
  // A scrolled page keeps its scroll-driven fold; an unscrolled one may stop all motion.
  const body = scrolled ? await scrolledScreenshot(page, options) : await page.screenshot({ ...options, animations: 'disabled' });
  await info.attach(name, { body, contentType: 'image/png' });
  return file;
}
