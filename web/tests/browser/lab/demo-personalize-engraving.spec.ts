import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect, test, type Locator, type Page } from '@playwright/test';
import en from '../../../features/brand-options/en.json';
import ar from '../../../features/brand-options/ar.json';

/*
 * The demo Personalize, served the demo brand exactly as the demo publishes it (demo/customization.json).
 * The page promises an engraving on the case back, so the demo brand offers one: a text field with the brand's
 * line limits, the 3D watch turned to its back showing the words as they are typed, and the engraving's listed
 * price in the page total and in the saved design, the same amount in both.
 * Runs where the demo is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB !== 'on', 'this is the demo copy of Personalize');

type DemoOption = { kind: string; id: string; component: string; label: { en: string; ar: string }; details: Record<string, unknown> };
const demo = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../demo/customization.json'), 'utf8')) as {
  brand: { id: string; public_name: string }; base_model: string; caliber: string; options: DemoOption[];
};

const api = '/api/web/v1', root = `${api}/catalog/v1/brand-options`;
const BUYER = '4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const brand = { organization_id: demo.brand.id, name: { en: demo.brand.public_name, ar: demo.brand.public_name }, kind: 'brand', status: 'active', offerings: ['customization'], sample: true };
const items = demo.options.map(option => ({ ...option, revision: 1, base_models: [demo.base_model], calibers: [demo.caliber], available: true }));
const engraving = items.find(option => option.kind === 'engraving');
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;
const session = { access_token: 'test-token', token_type: 'Bearer', expires_in: 900, account: { id: BUYER, email: 'buyer@example.test', display_name: 'Test Buyer' },
  principal: { actor: { subject_id: BUYER, session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] }, access_fingerprint: 'fingerprint-1' };

type Selection = { kind: string; component: string; option_id: string; option_revision: number; reference_ids: string[]; definition: unknown; current: boolean; engraving_text: string | null };

/** A signed-in buyer: the demo brand with every option it publishes, and a design store that keeps what is saved. */
async function serve(page: Page) {
  const designs = new Map<string, { revision: number; selections: Selection[] }>();
  const design = (id: string) => {
    const found = designs.get(id)!;
    return { id, brand_id: demo.brand.id, base_model: demo.base_model, caliber: demo.caliber, revision: found.revision, state: 'saved_not_submitted',
      feasibility: 'not_assessed', reference_ids: [], updated_at: '2026-12-01T00:00:00Z', selections: found.selections };
  };
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), key = `${request.method()} ${url.pathname}`;
    let answer: { status: number; body: unknown } = { status: 503, body: { error: { code: 'unavailable', request_id: 'demo-personalize-engraving' } } };
    const saving = request.method() === 'PUT' && url.pathname.match(new RegExp(`^${root}/configurations/([^/]+)/([a-z]+)$`));
    const reading = request.method() === 'GET' && url.pathname.match(new RegExp(`^${root}/configurations/([^/]+)$`));
    if (key === `POST ${api}/identity/v1/accounts/refresh`) answer = { status: 200, body: session };
    else if (key === `GET ${root}/brands`) answer = { status: 200, body: { items: [brand], next_after: null } };
    else if (key === `GET ${root}/brands/${demo.brand.id}`) answer = { status: 200, body: { brand, items } };
    else if (key === `GET ${root}/configurations`) answer = { status: 200, body: { items: [...designs.keys()].map(design) } };
    else if (saving) {
      const [, id, kind] = saving, body = request.postDataJSON();
      const option = items.find(item => item.id === body.option_id)!;
      const found = designs.get(id) ?? { revision: 0, selections: [] };
      const definition = { component: option.component, label: option.label, base_models: option.base_models, calibers: option.calibers, available: option.available, details: option.details };
      found.selections = [...found.selections.filter(item => !(item.kind === kind && item.component === body.component)),
        { kind, component: body.component, option_id: option.id, option_revision: option.revision, reference_ids: body.reference_ids, definition, current: true, engraving_text: body.engraving_text ?? null }];
      found.revision += 1;
      designs.set(id, found);
      answer = { status: 200, body: design(id) };
    } else if (reading && designs.has(reading[1])) answer = { status: 200, body: design(reading[1]) };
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

test('the demo brand offers an engraving on the case back, with line limits and a listed price', () => {
  expect(engraving, 'the demo brand publishes an engraving').toBeTruthy();
  expect(engraving!.component).toBe('case');
  expect(engraving!.details.position).toBe('case_back');
  expect(engraving!.details.max_lines).toBeGreaterThanOrEqual(1);
  expect(engraving!.details.max_line_length).toBeGreaterThanOrEqual(1);
  expect(engraving!.details.price_change_usd_minor).toEqual(expect.any(Number));
  expect(engraving!.details.price_change_usd_minor as number).toBeGreaterThan(0);
});

for (const size of SIZES) for (const locale of ['en', 'ar'] as const) {
  const t = locale === 'ar' ? ar : en;
  test(`the engraving shows on the case back and is priced the same in the total and the saved design in ${locale} at ${size.width}`, async ({ baseURL }, info) => {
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
      await page.locator('.bo-categories:visible .bt-segmented').getByRole('radio', { name: t.tabFinishing }).click();

      // The engraving block: a text field with the brand's line limits and its listed price.
      const block = page.locator('.bo-engraving');
      await expect(block, 'Finishing offers the engraving').toBeVisible({ timeout: 20_000 });
      const field = block.getByRole('textbox');
      // The limits are written in the page's own digits: Arabic-Indic on the Arabic page.
      const digits = (value: unknown) => locale === 'ar' ? String(value).replace(/[0-9]/g, digit => '٠١٢٣٤٥٦٧٨٩'[Number(digit)]) : String(value);
      const limits = t.engravingLimits.replace('{lines}', digits(engraving?.details.max_lines)).replace('{length}', digits(engraving?.details.max_line_length));
      await expect(block.locator('.bo-option-meta')).toHaveText(limits);
      const price = block.locator('.bo-price');
      await expect(price, 'the engraving lists a price, not one left to the quote').not.toHaveText(t.quoted);
      await expect(price).toContainText(/[0-9\u0660-\u0669]/);
      const listed = (await price.textContent())!.trim();

      // The 3D watch turns to its case back and shows the words as they are typed.
      const watch = page.locator('.bt-watch3d').first(), canvas = watch.locator('canvas');
      await field.fill(locale === 'ar' ? 'لرانيا' : 'For Rania');
      await expect(watch, 'the engraving draws the 3D watch').toHaveAttribute('data-ready', 'true', { timeout: 90_000 });
      const first = await still(canvas);
      await field.fill(locale === 'ar' ? 'لرانيا\n١٩٩٨' : 'For Rania\n1998');
      const second = await still(canvas);
      expect(second.equals(first), 'the case back follows the typed text').toBe(false);
      await info.attach(`engraving-${locale}-${size.width}.png`, { body: second, contentType: 'image/png' });

      // The page total and the summary line carry the engraving's price.
      const summary = page.locator('.bo-summary');
      const line = summary.locator('.bo-saved > div').filter({ hasText: t.unsaved });
      await expect(line.locator('.bo-price')).toHaveText(listed);
      await expect(summary.locator('.bo-total strong')).toHaveText(listed);
      await expect(page.locator('.bo-showcase .bo-total strong')).toHaveText(listed);

      // Saved, the design keeps the words and the same amount.
      await summary.getByRole('button', { name: t.save }).click();
      await expect(summary.getByRole('status').filter({ hasText: t.saved })).toBeVisible({ timeout: 20_000 });
      const kept = summary.locator('.bo-saved > div').filter({ hasText: t.savedChoice });
      await expect(kept).toHaveCount(1);
      await expect(kept.locator('.bo-engraved')).toHaveText(locale === 'ar' ? 'لرانيا\n١٩٩٨' : 'For Rania\n1998');
      await expect(kept.locator('.bo-price')).toHaveText(listed);
      await expect(summary.locator('.bo-total strong')).toHaveText(listed);
      await page.screenshot({ path: info.outputPath(`demo-personalize-engraving-${locale}-${size.width}.png`) });
    } finally { await browser.close(); }
  });
}
