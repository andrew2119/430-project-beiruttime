import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect, test, type Locator, type Page } from '@playwright/test';
import en from '../../../features/brand-options/en.json';
import ar from '../../../features/brand-options/ar.json';

/*
 * The demo Personalize, served the demo brand exactly as the demo publishes it (demo/customization.json).
 * The Lab tells a visitor the 3D watch shows their chosen case and dial, but the Dial tab had nothing to pick
 * and a dial design left the 3D watch as it was. Each dial design on the Dial tab now changes the dial face.
 * Runs where the demo is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB !== 'on', 'this is the demo copy of Personalize');

type DemoOption = { kind: string; id: string; component: string; label: { en: string; ar: string }; details: Record<string, unknown> };
const demo = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../demo/customization.json'), 'utf8')) as {
  brand: { id: string; public_name: string }; base_model: string; caliber: string; options: DemoOption[];
};

const api = '/api/web/v1';
const brand = { organization_id: demo.brand.id, name: { en: demo.brand.public_name, ar: demo.brand.public_name }, kind: 'brand', status: 'active', offerings: ['customization'], sample: true };
const items = demo.options.map(option => ({ ...option, revision: 1, base_models: [demo.base_model], calibers: [demo.caliber], available: true }));
const dials = items.filter(option => option.kind === 'dial');
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

/** A guest: the demo brand with every option it publishes. */
async function serve(page: Page) {
  await page.route('**/api/**', async route => {
    const request = route.request(), key = `${request.method()} ${new URL(request.url()).pathname}`;
    let answer: { status: number; body: unknown } = { status: 503, body: { error: { code: 'unavailable', request_id: 'demo-personalize-dial' } } };
    if (key === `POST ${api}/identity/v1/accounts/refresh`) answer = { status: 401, body: { error: { code: 'unauthorized', request_id: 'demo-personalize-dial' } } };
    else if (key === `GET ${api}/catalog/v1/brand-options/brands`) answer = { status: 200, body: { items: [brand], next_after: null } };
    else if (key === `GET ${api}/catalog/v1/brand-options/brands/${demo.brand.id}`) answer = { status: 200, body: { brand, items } };
    await route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
  });
}

/** The drawn watch once it has stopped changing between two looks half a second apart. */
async function still(canvas: Locator) {
  let last = await canvas.screenshot();
  for (let look = 0; look < 30; look++) {
    await canvas.page().waitForTimeout(500);
    const next = await canvas.screenshot();
    if (next.equals(last)) return next;
    last = next;
  }
  throw new Error('the watch never came to rest');
}

test('the demo brand publishes at least three dial designs, each with its own dial colour', () => {
  expect(dials.length).toBeGreaterThanOrEqual(3);
  const colours = dials.map(option => String(option.details.swatch ?? '').toLowerCase());
  for (const colour of colours) expect(colour).toMatch(/^#[0-9a-f]{6}$/);
  expect(new Set(colours).size, 'no two dial designs share a colour').toBe(colours.length);
});

for (const size of SIZES) for (const locale of ['en', 'ar'] as const) {
  const t = locale === 'ar' ? ar : en;
  test(`each dial design changes the 3D dial in ${locale} at ${size.width}`, async ({ baseURL }, info) => {
    test.skip(info.project.name !== 'desktop-chromium', 'the spec brings its own browser');
    test.setTimeout(240_000);
    // A runner has no graphics card: the watch is drawn in software. Reduced motion keeps it still between choices.
    const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    try {
      const context = await browser.newContext({ baseURL, viewport: size, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await serve(page);
      await page.goto(`/${locale}/customize`);
      // A visitor who reads Personalize has put the Lab's how to try it panel away.
      const panel = page.locator('.lab-panel');
      await expect(panel).toBeVisible({ timeout: 20_000 });
      await panel.locator('.lab-panel-head .lab-close').click();
      await expect(panel).toHaveCount(0);
      await page.locator('.bo-categories:visible .bt-segmented').getByRole('radio', { name: t.tabDial }).click();
      const options = page.locator('.bo-options .bo-option');
      await expect(options, 'the Dial tab offers the demo brand\'s dial designs').toHaveCount(dials.length, { timeout: 20_000 });
      const watch = page.locator('.bt-watch3d').first(), canvas = watch.locator('canvas');
      const seen: Buffer[] = [];
      for (let index = 0; index < dials.length; index++) {
        const option = options.nth(index);
        await option.locator('.bo-option-head').click();
        await expect(option).toHaveAttribute('data-selected', 'true');
        await expect(watch, `${dials[index].label[locale]} draws the 3D watch`).toHaveAttribute('data-ready', 'true', { timeout: 90_000 });
        const shot = await still(canvas);
        for (const earlier of seen) expect(shot.equals(earlier), `${dials[index].label[locale]} changes the dial face`).toBe(false);
        seen.push(shot);
        await info.attach(`dial-${index + 1}-${locale}-${size.width}.png`, { body: shot, contentType: 'image/png' });
      }
      await page.screenshot({ path: info.outputPath(`demo-personalize-dial-${locale}-${size.width}.png`) });
    } finally { await browser.close(); }
  });
}
