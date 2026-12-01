import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import en from '../../../features/brand-options/en.json';
import ar from '../../../features/brand-options/ar.json';
import { LISTS } from '../../../features/brand-options/lists';

/*
 * The demo Personalize, served the demo brand exactly as the demo publishes it (demo/customization.json),
 * to a signed-in buyer whose saved choices the spec keeps.
 * The Lab tells a visitor the 3D watch shows their chosen case and dial and the price changes with each choice.
 * The Dial tab had nothing to pick, a dial design neither moved the price nor changed the 3D watch, and a
 * finishing package left the 3D watch as it was. Now each dial design moves the total and changes the dial face,
 * each finishing package changes the case, and the saved choices total the same amount the page showed.
 * Runs where the demo is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB !== 'on', 'this is the demo copy of Personalize');

type DemoOption = { kind: string; id: string; component: string; label: { en: string; ar: string }; details: Record<string, unknown> };
const demo = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../demo/customization.json'), 'utf8')) as {
  brand: { id: string; public_name: string }; base_model: string; caliber: string; options: DemoOption[];
};

const api = '/api/web/v1';
const root = `${api}/catalog/v1/brand-options`;
const BUYER = '00000000-0000-4000-8000-0000000000b1';
const session = { access_token: 'test-token', token_type: 'Bearer', expires_in: 900, account: { id: BUYER, email: 'buyer@example.test', display_name: 'Test Buyer' },
  principal: { actor: { subject_id: BUYER, session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: 'fingerprint-1' };
const brand = { organization_id: demo.brand.id, name: { en: demo.brand.public_name, ar: demo.brand.public_name }, kind: 'brand', status: 'active', offerings: ['customization'], sample: true };
const items = demo.options.map(option => ({ ...option, revision: 1, base_models: [demo.base_model], calibers: [demo.caliber], available: true }));
const dials = items.filter(option => option.kind === 'dial');
const finishings = items.filter(option => option.kind === 'sophistication');
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;
const LOCALES = ['en', 'ar'] as const;

/** A signed-in buyer and the demo brand with every option it publishes; saved choices are kept as the service keeps them. */
async function serve(page: Page) {
  const configurations = new Map<string, Record<string, unknown> & { revision: number; selections: Record<string, unknown>[] }>();
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname, key = `${request.method()} ${pathname}`;
    const fail = (status: number, code: string) => ({ status, body: { error: { code, request_id: 'demo-personalize-dial' } } });
    let answer: { status: number; body: unknown } = fail(503, 'unavailable');
    const saving = request.method() === 'PUT' && pathname.match(/\/configurations\/([^/]+)\/([a-z]+)$/);
    const reading = request.method() === 'GET' && pathname.match(/\/configurations\/([^/]+)$/);
    if (key === `POST ${api}/identity/v1/accounts/refresh`) answer = { status: 200, body: session };
    else if (key === `GET ${root}/brands`) answer = { status: 200, body: { items: [brand], next_after: null } };
    else if (key === `GET ${root}/brands/${demo.brand.id}`) answer = { status: 200, body: { brand, items } };
    else if (key === `GET ${root}/configurations`) answer = { status: 200, body: { items: [...configurations.values()].map(({ id, brand_id, base_model, caliber, revision }) => ({ id, brand_id, base_model, caliber, revision })) } };
    else if (reading) answer = configurations.has(reading[1]) ? { status: 200, body: configurations.get(reading[1]) } : fail(404, 'not_found');
    else if (saving) {
      const write = request.postDataJSON() as { brand_id: string; base_model: string; caliber: string; option_id: string; option_revision: number; expected_revision: number; component: string; reference_ids: string[] };
      const option = items.find(item => item.id === write.option_id)!;
      const prior = configurations.get(saving[1]) ?? { id: saving[1], brand_id: write.brand_id, base_model: write.base_model, caliber: write.caliber, revision: 0,
        state: 'saved_not_submitted', feasibility: 'not_assessed', reference_ids: [], updated_at: '2026-12-01T00:00:00Z', selections: [] };
      if (write.expected_revision !== prior.revision) answer = fail(409, 'conflict');
      else {
        const { kind, id, revision, ...definition } = option;
        const selection = { kind, component: option.component, option_id: id, option_revision: revision, reference_ids: write.reference_ids, definition, current: true };
        const next = { ...prior, revision: prior.revision + 1, selections: [...prior.selections.filter(s => s.kind !== kind || s.component !== option.component), selection] };
        configurations.set(saving[1], next);
        answer = { status: 200, body: next };
      }
    }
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

/** Personalize for the buyer, the Lab's how to try it panel put away. A runner has no graphics card: the watch is drawn in software. */
async function open(browser: Browser, baseURL: string | undefined, size: { width: number; height: number }, locale: 'en' | 'ar') {
  // Reduced motion keeps the watch still between choices.
  const context = await browser.newContext({ baseURL, viewport: size, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await serve(page);
  await page.goto(`/${locale}/customize`);
  const panel = page.locator('.lab-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await panel.locator('.lab-panel-head .lab-close').click();
  await expect(panel).toHaveCount(0);
  return page;
}

const tab = (page: Page, name: string) => page.locator('.bo-categories:visible .bt-segmented').getByRole('radio', { name }).click();
// The Finishing tab can hold more than one part (a case back engraving sits on the case), so a buyer picks the finishing part.
const finishingPart = (page: Page, locale: 'en' | 'ar') =>
  page.locator('.bo-part-row .bt-segmented').getByRole('radio', { name: LISTS[locale].parts.package, exact: true }).click();
const total = (page: Page, where: 'showcase' | 'summary') => page.locator(`.bo-${where} .bo-total strong`);

/** Picks the option, waits for the watch to draw it, and checks the drawn watch differs from every earlier look. */
async function pickAndLook(page: Page, option: Locator, name: string, seen: Buffer[]) {
  await option.locator('.bo-option-head').click();
  await expect(option).toHaveAttribute('data-selected', 'true');
  const watch = page.locator('.bt-watch3d').first();
  await expect(watch, `${name} draws the 3D watch`).toHaveAttribute('data-ready', 'true', { timeout: 90_000 });
  const shot = await still(watch.locator('canvas'));
  for (const earlier of seen) expect(shot.equals(earlier), `${name} changes the 3D watch`).toBe(false);
  seen.push(shot);
  return shot;
}

test('the demo brand publishes priced dial designs with their own colours and finishing packages with a case finish', () => {
  expect(dials.length, 'dial designs').toBeGreaterThanOrEqual(3);
  const colours = dials.map(option => String(option.details.swatch ?? '').toLowerCase());
  for (const colour of colours) expect(colour).toMatch(/^#[0-9a-f]{6}$/);
  expect(new Set(colours).size, 'no two dial designs share a colour').toBe(colours.length);
  const prices = dials.map(option => option.details.price_change_usd_minor);
  for (const price of prices) expect(Number.isSafeInteger(price) && (price as number) > 0, 'each dial design lists a price').toBe(true);
  expect(new Set(prices).size, 'no two dial designs share a price').toBe(prices.length);
  expect(finishings.length, 'finishing packages').toBeGreaterThanOrEqual(2);
  const finishes = finishings.map(option => option.details.case_finish);
  for (const finish of finishes) expect(['polished', 'brushed', 'black']).toContain(finish);
  expect(new Set(finishes).size, 'no two finishing packages share a case finish').toBe(finishes.length);
});

for (const size of SIZES) for (const locale of LOCALES) {
  const t = locale === 'ar' ? ar : en;

  test(`each dial design moves the total and changes the 3D dial in ${locale} at ${size.width}`, async ({ baseURL }, info) => {
    test.skip(info.project.name !== 'desktop-chromium', 'the spec brings its own browser');
    test.setTimeout(240_000);
    const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    try {
      const page = await open(browser, baseURL, size, locale);
      await tab(page, t.tabDial);
      const options = page.locator('.bo-options .bo-option');
      await expect(options, 'the Dial tab offers the demo brand\'s dial designs').toHaveCount(Math.max(dials.length, 3), { timeout: 20_000 });
      const seen: Buffer[] = [], totals: string[] = [];
      for (let index = 0; index < dials.length; index++) {
        const name = dials[index].label[locale];
        const shot = await pickAndLook(page, options.nth(index), name, seen);
        await expect(options.nth(index).locator('.bo-price'), `${name} lists its price`).not.toHaveText(t.quoted);
        const shown = (await total(page, 'showcase').innerText()).trim();
        expect(shown, `${name} moves the total`).not.toBe(t.quoted);
        expect(totals, `${name} moves the total`).not.toContain(shown);
        totals.push(shown);
        await info.attach(`dial-${index + 1}-${locale}-${size.width}.png`, { body: shot, contentType: 'image/png' });
      }
      await page.screenshot({ path: info.outputPath(`demo-personalize-dial-${locale}-${size.width}.png`) });
    } finally { await browser.close(); }
  });

  test(`each finishing package changes the 3D case in ${locale} at ${size.width}`, async ({ baseURL }, info) => {
    test.skip(info.project.name !== 'desktop-chromium', 'the spec brings its own browser');
    test.setTimeout(240_000);
    const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    try {
      const page = await open(browser, baseURL, size, locale);
      const seen: Buffer[] = [];
      // The polished steel case first, so the watch is drawn before any finishing.
      await tab(page, t.tabMaterial);
      await pickAndLook(page, page.locator('.bo-options .bo-option').first(), 'the polished steel case', seen);
      await tab(page, t.tabFinishing);
      await finishingPart(page, locale);
      const options = page.locator('.bo-options .bo-option');
      await expect(options, 'the Finishing tab offers the demo brand\'s finishing packages').toHaveCount(Math.max(finishings.length, 2), { timeout: 20_000 });
      for (let index = 0; index < finishings.length; index++) {
        const shot = await pickAndLook(page, options.nth(index), finishings[index].label[locale], seen);
        await info.attach(`finishing-${index + 1}-${locale}-${size.width}.png`, { body: shot, contentType: 'image/png' });
      }
    } finally { await browser.close(); }
  });

  test(`the saved choices total what the page showed, after a reload too, in ${locale} at ${size.width}`, async ({ baseURL }, info) => {
    test.skip(info.project.name !== 'desktop-chromium', 'the spec brings its own browser');
    test.setTimeout(240_000);
    const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    try {
      const page = await open(browser, baseURL, size, locale);
      const pick = async (name: string, index: number) => {
        await tab(page, name);
        if (name === t.tabFinishing) await finishingPart(page, locale);
        const option = page.locator('.bo-options .bo-option').nth(index);
        await option.locator('.bo-option-head').click();
        await expect(option).toHaveAttribute('data-selected', 'true');
      };
      await pick(t.tabMaterial, 1);
      await pick(t.tabDial, 1);
      await expect(total(page, 'showcase'), 'a dial design is priced, not left to the quote').not.toHaveText(t.quoted);
      await pick(t.tabFinishing, 0);
      const shown = (await total(page, 'showcase').innerText()).trim();
      await expect(total(page, 'summary')).toHaveText(shown);
      await page.locator('.bo-summary').getByRole('button', { name: t.save }).click();
      const saved = page.locator('.bo-saved small');
      await expect(saved).toHaveCount(3);
      for (const line of await saved.all()) await expect(line).toHaveText(t.savedChoice);
      await expect(total(page, 'summary'), 'the saved choices total what the page showed').toHaveText(shown);
      await expect(total(page, 'showcase')).toHaveText(shown);
      await page.reload();
      await expect(page.locator('.bo-saved small')).toHaveCount(3, { timeout: 20_000 });
      await expect(total(page, 'summary'), 'the saved choices still total the same after a reload').toHaveText(shown);
      await page.screenshot({ path: info.outputPath(`demo-personalize-saved-${locale}-${size.width}.png`) });
    } finally { await browser.close(); }
  });
}
