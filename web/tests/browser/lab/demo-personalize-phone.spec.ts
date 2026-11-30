import { expect, test, type Page } from '@playwright/test';
import en from '../../../features/brand-options/en.json';
import ar from '../../../features/brand-options/ar.json';

/*
 * The rebuilt Personalize on a 390 px phone, English and Arabic: one brand with published parts and
 * three official brands that offer customization but have published nothing yet.
 * Each waiting brand got its own notice box, the three pickers stacked one per row, and the part tabs
 * sat under all of it, off the first screen.
 * The waiting brands now share one notice, base model and caliber share a row, and the watch is the
 * phone's hero: full width, its notes below it, then the four tabs (Color, Material, Dial, Finishing), before the pickers on screen and
 * in keyboard order. The parts, their prices, the engraving and the 3D watch all still show.
 * Runs where the demo is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB !== 'on', 'this is the demo copy of Personalize');

/** The smallest share of the content box the phone watch may fill. */
const HERO_SHARE = 0.9;

const api = '/api/web/v1';
const BRAND = '2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e';
const brand = { organization_id: BRAND, name: { en: 'Sample Brand', ar: 'علامة تجريبية' }, kind: 'brand', status: 'active', offerings: ['material', 'engraving'], sample: true };
const fit = { base_models: ['Base-1'], calibers: ['CAL-1'], available: true, revision: 1 };
const metal = (index: number, component: string, label: string) => ({
  ...fit, id: `00000000-0000-4000-8000-00000000001${index}`, kind: 'material', component, label: { en: label, ar: label },
  details: { material: { en: 'Gold', ar: 'ذهب' }, grade: '18K', construction: 'solid', substrate: null, thickness_micrometers: null, swatch: '#c9a35c' },
});
const items = [
  metal(1, 'case', 'Gold case'), metal(2, 'bezel', 'Gold bezel'), metal(3, 'crown', 'Gold crown'), metal(4, 'strap', 'Gold buckle'),
  { ...fit, id: '00000000-0000-4000-8000-000000000019', kind: 'engraving', component: 'case', label: { en: 'Engraving', ar: 'نقش' },
    details: { position: 'case_back', max_lines: 3, max_line_length: 24 } },
];
const waiting = ['Atelier Arz', 'Chronaq', 'Maison Cedre'];

/** A guest: one brand with parts, three official brands still waiting to publish theirs. */
async function serve(page: Page) {
  const roster = waiting.map((public_name, index) => ({
    id: `00000000-0000-4000-8000-00000000000${index + 1}`, public_name, kind: 'brand', capabilities: ['customization'], state: 'active',
    revision: 1, sample: false, platform_onboarded: true, authenticated_business: true, independent_watch_authentication_required: false,
  }));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const answers: Record<string, unknown> = {
      [`${api}/catalog/v1/brand-options/brands`]: { items: [brand], next_after: null },
      [`${api}/catalog/v1/brand-options/brands/${BRAND}`]: { brand, items },
      [`${api}/identity/v2/businesses`]: { items: roster, page: 1, page_size: 25, total: roster.length },
    };
    const known = url.pathname in answers;
    const status = known ? 200 : url.pathname === `${api}/identity/v1/accounts/refresh` ? 401 : 503;
    const body = known ? answers[url.pathname] : { error: { code: status === 401 ? 'unauthorized' : 'unavailable', request_id: 'demo-personalize-phone' } };
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

for (const locale of ['en', 'ar'] as const) {
  const t = locale === 'ar' ? ar : en;
  test(`the demo Personalize keeps the watch first and the part tabs on screen in ${locale} at 390`, async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await serve(page);
    await page.goto(`/${locale}/customize`);
    // A visitor who reads Personalize has put the Lab's how to try it panel away; it sits above the page on a phone.
    await page.locator('.lab-panel .lab-close').click();
    await expect(page.locator('.lab-panel')).toHaveCount(0);
    // The first page of a fresh build can take a while to read the official brands.
    await expect(page.locator('.bo-awaiting')).toBeVisible({ timeout: 20_000 });
    const note = page.locator('.bo-awaiting .notice');
    await expect(note).toHaveCount(1);
    for (const name of waiting) await expect(note.locator('bdi', { hasText: name })).toHaveCount(1);
    const row = page.locator('.bo-categories:visible .bt-segmented');
    await expect(row).toBeVisible();
    const tabs = row.getByRole('radio');
    await expect(tabs).toHaveCount(4);
    for (const tab of await tabs.all()) {
      await expect(tab).toBeInViewport({ ratio: 1 });
      // Nothing (the bottom bar, the page's scroll edge) covers any corner of the tab.
      const covered = await tab.evaluate(element => {
        const box = element.getBoundingClientRect();
        const corners: [number, number][] = [[box.left + 1, box.top + 1], [box.right - 1, box.top + 1], [box.left + 1, box.bottom - 1], [box.right - 1, box.bottom - 1]];
        return corners.filter(([x, y]) => { const hit = document.elementFromPoint(x, y); return !hit || !element.contains(hit); }).length;
      });
      expect(covered, `${await tab.innerText()} is fully above the bottom bar`).toBe(0);
    }
    // The phone's first screen, before any scroll.
    await page.screenshot({ path: info.outputPath(`demo-personalize-phone-${locale}-390-first-screen.png`), animations: 'disabled' });
    const layout = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const content = document.querySelector('.bo-layout')!, style = getComputedStyle(content);
      const tabs = [...document.querySelectorAll('.bo-categories')].find(element => element.getClientRects().length > 0)!;
      const notes = [...document.querySelectorAll('.bo-showcase .bo-note')].filter(element => element.getClientRects().length > 0);
      return {
        content: content.getBoundingClientRect().width - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd),
        watch: box('.bt-watch3d'), note: notes.at(-1)!.getBoundingClientRect(), tabs: tabs.getBoundingClientRect(), pickers: box('.bo-binding'),
        tabsFirst: !!(tabs.compareDocumentPosition(document.querySelector('.bo-binding')!) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    });
    expect(layout.watch.width / layout.content, `the watch fills at least ${HERO_SHARE * 100}% of the content width`).toBeGreaterThanOrEqual(HERO_SHARE);
    expect(layout.note.top, 'the illustration note sits below the watch').toBeGreaterThanOrEqual(layout.watch.bottom);
    expect(layout.tabs.top, 'the part tabs sit under the watch and its notes').toBeGreaterThanOrEqual(layout.note.bottom);
    expect(layout.tabs.bottom, 'the part tabs sit above the pickers').toBeLessThanOrEqual(layout.pickers.top);
    expect(layout.tabsFirst, 'keyboard order reaches the part tabs before the pickers').toBe(true);
    const pickers = await page.locator('.bo-binding > div').evaluateAll(cells => cells.map(cell => Math.round(cell.getBoundingClientRect().top)));
    expect(pickers, 'brand, base model and caliber all show').toHaveLength(3);
    expect(pickers[1], 'base model and caliber share a row').toBe(pickers[2]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'nothing runs off the side').toBe(true);
    // The parts, their prices, the engraving and the 3D watch all still show.
    await expect(page.locator('.bt-watch3d')).toBeVisible();
    const option = page.locator('.bo-option').first();
    await expect(option).toBeVisible();
    await expect(option.locator('.bo-price')).not.toBeEmpty();
    await option.locator('.bo-option-head').click();
    await expect(page.locator('.bo-showcase .bo-total')).toContainText(t.priceChange);
    // Finishing holds the engraving.
    await row.getByRole('radio', { name: t.tabFinishing }).click();
    await expect(page.locator('.bo-engraving textarea')).toBeVisible();
  });
}
