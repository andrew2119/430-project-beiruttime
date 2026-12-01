import { expect, test, type Page } from '@playwright/test';
import en from '../../../features/brand-options/en.json';
import ar from '../../../features/brand-options/ar.json';

/*
 * On live (30 Nov 2026, 390 px phone, English and Arabic) three official brands offered
 * customization but had published no options yet. Each one got its own notice box under three
 * stacked pickers, so the four part tabs sat under the bottom bar, off the first screen.
 * The waiting brands now share one short notice, and base model and caliber sit side by side.
 * The watch is the phone's hero: at least 90 percent of the content width, its note below it,
 * and the part tabs right under it, before the pickers' card on screen and in keyboard order.
 */

/** The smallest share of the content box the phone watch may fill. */
const HERO_SHARE = 0.9;

const api = '/api/web/v1';
const brands = ['Atelier Arz', 'Chronaq', 'Sample Brand'];

/** A brand that has published one case material for Base-1 with CAL-1. */
const published = { organization_id: '00000000-0000-4000-8000-000000000021', name: { en: 'Sample Brand', ar: 'علامة تجريبية' }, kind: 'brand', status: 'active', offerings: ['material'], sample: false };
const gold = { id: '00000000-0000-4000-8000-000000000022', revision: 1, kind: 'material', component: 'case', label: { en: 'Sample gold', ar: 'ذهب تجريبي' }, base_models: ['Base-1'], calibers: ['CAL-1'], available: true,
  details: { material: { en: 'Gold', ar: 'ذهب' }, grade: '18K', construction: 'solid', substrate: null, thickness_micrometers: null, swatch: '#c9a35c' } };

/** A guest with one brand that has published options; anything unlisted is an outage. */
async function servePublished(page: Page) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const answers: Record<string, unknown> = {
      [`${api}/catalog/v1/brand-options/brands`]: { items: [published], next_after: null },
      [`${api}/catalog/v1/brand-options/brands/${published.organization_id}`]: { brand: published, items: [gold] },
      [`${api}/identity/v2/businesses`]: { items: [], page: 1, page_size: 25, total: 0 },
    };
    const known = url.pathname in answers;
    const status = known ? 200 : url.pathname === `${api}/identity/v1/accounts/refresh` ? 401 : 503;
    const body = known ? answers[url.pathname] : { error: { code: status === 401 ? 'unauthorized' : 'unavailable', request_id: 'personalize-published' } };
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

/** A guest on live today: three customizing brands, none with published options. */
async function serve(page: Page) {
  const items = brands.map((public_name, index) => ({
    id: `00000000-0000-4000-8000-00000000000${index + 1}`, public_name, kind: 'brand', capabilities: ['customization'], state: 'active',
    revision: 1, sample: false, platform_onboarded: true, authenticated_business: true, independent_watch_authentication_required: false,
  }));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const answers: Record<string, unknown> = {
      [`${api}/catalog/v1/brand-options/brands`]: { items: [], next_after: null },
      [`${api}/identity/v2/businesses`]: { items, page: 1, page_size: 25, total: items.length },
    };
    const known = url.pathname in answers;
    const status = known ? 200 : url.pathname === `${api}/identity/v1/accounts/refresh` ? 401 : 503;
    const body = known ? answers[url.pathname] : { error: { code: status === 401 ? 'unauthorized' : 'unavailable', request_id: 'personalize-waiting' } };
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

for (const locale of ['en', 'ar'] as const) {
  const t = locale === 'ar' ? ar : en;
  test(`three waiting brands leave the part tabs above the bottom bar in ${locale} at 390`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await serve(page);
    await page.goto(`/${locale}/customize`);
    const note = page.locator('.bo-awaiting .notice');
    await expect(note).toHaveCount(1);
    for (const name of brands) await expect(note.locator('bdi', { hasText: name })).toHaveCount(1);
    const row = page.locator('.bo-categories:visible .bt-segmented');
    await expect(row).toBeVisible();
    for (const label of [t.tabColor, t.tabMaterial, t.tabDial, t.tabFinishing]) {
      const tab = row.getByText(label, { exact: true });
      await expect(tab).toBeInViewport({ ratio: 1 });
      // Nothing (the bottom bar, the page's scroll edge) covers any corner of the tab.
      const covered = await tab.evaluate(element => {
        const box = element.getBoundingClientRect();
        const corners: [number, number][] = [[box.left + 1, box.top + 1], [box.right - 1, box.top + 1], [box.left + 1, box.bottom - 1], [box.right - 1, box.bottom - 1]];
        const tab = element.closest('button,[role=tab],[role=radio],a') ?? element;
        return corners.filter(([x, y]) => { const hit = document.elementFromPoint(x, y); return !hit || !tab.contains(hit); }).length;
      });
      expect(covered, `${label} is fully above the bottom bar`).toBe(0);
    }
    const layout = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const content = document.querySelector('.bo-layout')!, style = getComputedStyle(content);
      const tabs = [...document.querySelectorAll('.bo-categories')].find(element => element.getClientRects().length > 0)!;
      return {
        content: content.getBoundingClientRect().width - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd),
        watch: box('.bt-watch3d'), note: box('.bo-note'), tabs: tabs.getBoundingClientRect(), pickers: box('.bo-workbench'),
        tabsFirst: !!(tabs.compareDocumentPosition(document.querySelector('.bo-workbench')!) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    });
    expect(layout.watch.width / layout.content, `the watch fills at least ${HERO_SHARE * 100}% of the content width`).toBeGreaterThanOrEqual(HERO_SHARE);
    expect(layout.note.top, 'the illustration note sits below the watch').toBeGreaterThanOrEqual(layout.watch.bottom);
    expect(layout.tabs.top, 'the part tabs sit under the watch and its note').toBeGreaterThanOrEqual(layout.note.bottom);
    expect(layout.tabs.bottom, 'the part tabs sit above the pickers').toBeLessThanOrEqual(layout.pickers.top);
    expect(layout.tabsFirst, 'keyboard order reaches the part tabs before the pickers').toBe(true);
    // No brand here has published options, so the line draws no pickers at all; the next test proves the row.
    await expect(page.locator('.bo-binding > div'), 'no pickers without published options').toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'nothing runs off the side').toBe(true);
  });

  test(`a brand with published options puts base model and caliber in one row in ${locale} at 390`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await servePublished(page);
    await page.goto(`/${locale}/customize`);
    await expect(page.locator('#bo-base')).toBeVisible();
    await expect(page.locator('#bo-caliber')).toBeVisible();
    const cells = page.locator('.bo-binding > div');
    await expect(cells).toHaveCount(3);
    const tops = await cells.evaluateAll(list => list.map(cell => Math.round(cell.getBoundingClientRect().top)));
    expect(tops[1], 'base model and caliber share a row').toBe(tops[2]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'nothing runs off the side').toBe(true);
  });
}
