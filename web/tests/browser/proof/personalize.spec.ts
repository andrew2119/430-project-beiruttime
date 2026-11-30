import { chromium, expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import copy from '../../../features/brand-options/en.json';
import { LISTS } from '../../../features/brand-options/lists';

/**
 * Pictures of Personalize as a guest: first the page while no brand offers personal orders, then,
 * after the demonstration brand is added to the check stack, a watch with several parts chosen.
 * Sizes match the other proof pictures: desktop 1440x900, and phone 390x844 at pixel ratio 3,
 * English, light theme. The order matters: the empty page can only be pictured before the brand
 * is added.
 */
const SIZES = [
  { name: '1440', options: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  { name: '390', options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
] as const;
const PICKS = [
  { part: LISTS.en.parts.case, option: 'Rose gold coated' },
  { part: LISTS.en.parts.bezel, option: 'Ceramic bezel' },
  { part: LISTS.en.parts.strap, option: 'Tan' },
  { part: LISTS.en.parts.dial, option: 'Midnight blue' },
] as const;

async function shoot(page: Page, info: TestInfo, name: string) {
  await page.waitForTimeout(1_500);
  const file = info.outputPath(`${name}.png`);
  await page.screenshot({ path: file, animations: 'disabled' });
  await info.attach(name, { path: file, contentType: 'image/png' });
}

/** Loads the live 3D watch where the page offers it; where it cannot load, the still stays and is pictured. */
async function showWatch(page: Page) {
  const turn = page.getByRole('button', { name: copy.turn });
  if (await turn.isVisible().catch(() => false)) await turn.click();
  await page.locator('.bt-watch3d[data-ready="true"]').first().waitFor({ timeout: 60_000 }).catch(() => undefined);
}

async function visit(baseURL: string, size: (typeof SIZES)[number], run: (page: Page) => Promise<void>) {
  // WebGL in a headless browser on a runner draws through the software renderer.
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  try {
    const context = await browser.newContext({ ...size.options, baseURL, colorScheme: 'light', locale: 'en-US' });
    await context.addCookies([
      { name: 'bt-theme', value: 'light', url: baseURL, sameSite: 'Lax' },
      { name: 'bt-locale', value: 'en', url: baseURL, sameSite: 'Lax' },
    ]);
    const page = await context.newPage();
    await page.goto('/en/customize');
    await expect(page.locator('main').first()).toBeVisible();
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    await page.evaluate(() => document.fonts.ready);
    await run(page);
  } finally {
    await browser.close();
  }
}

test.describe('Personalize', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeEach(({ browserName }, info) => {
    test.skip(browserName !== 'chromium' || info.project.name !== 'desktop-chromium', 'pictured once, at both sizes, from the desktop run');
  });
  test.setTimeout(240_000);

  for (const size of SIZES) {
    test(`with no brand offering it, at ${size.name}`, async ({ baseURL }, info) => {
      await visit(baseURL!, size, async (page) => {
        await expect(page.getByRole('heading', { name: copy.emptyTitle })).toBeVisible({ timeout: 60_000 });
        await shoot(page, info, `personalize-empty-${size.name}`);
        await showWatch(page);
        await shoot(page, info, `personalize-empty-watch-${size.name}`);
      });
    });
  }

  test.describe('with the demonstration brand', () => {
    test.beforeAll(({ browserName }, info) => {
      if (browserName !== 'chromium' || info.project.name !== 'desktop-chromium') return;
      const run = join(process.env.RUNNER_TEMP || '/tmp', 'bt-run-gallery');
      execFileSync('python', ['demo/seed_customization.py', '--run', run], {
        cwd: join(process.cwd(), '..'), stdio: 'inherit',
        env: { ...process.env, BT_ENVIRONMENT: 'demo', BT_DEMO_SEED: 'sample-accounts-only' },
      });
    });

    for (const size of SIZES) {
      test(`a watch with parts chosen, at ${size.name}`, async ({ baseURL }, info) => {
        await visit(baseURL!, size, async (page) => {
          await expect(page.locator('.bo-option').first()).toBeVisible({ timeout: 60_000 });
          // A phone opens on the still picture: the choices below must bring the watch up by themselves.
          if (size.name === '1440') await showWatch(page);
          await shoot(page, info, `personalize-opened-${size.name}`);
          for (const pick of PICKS) {
            await page.locator('.bo-categories').getByText(pick.part, { exact: true }).click();
            const row = page.locator('.bo-option').filter({ has: page.getByText(pick.option, { exact: true }) });
            await row.locator('.bo-option-head').click();
            await expect(row).toHaveAttribute('data-selected', 'true');
          }
          // Back to the top, whichever box scrolls.
          await page.evaluate(() => {
            window.scrollTo(0, 0);
            document.querySelectorAll('*').forEach((node) => { if (node.scrollTop) node.scrollTop = 0; });
          });
          await expect(page.locator('.bt-watch3d[data-ready="true"]').first()).toBeVisible({ timeout: 60_000 });
          await shoot(page, info, `personalize-chosen-${size.name}`);
          await page.locator('.bo-summary').scrollIntoViewIfNeeded();
          await shoot(page, info, `personalize-summary-${size.name}`);
        });
      });
    }
  });
});
