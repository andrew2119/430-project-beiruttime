import { expect, test, type Page } from '@playwright/test';

/**
 * One type ladder for every surface, read as the browser draws it: 14px body
 * text, 13px descriptions at line height 1.4, 15px heavy card titles, 16px
 * section headings, the 24px page title (20px on a phone), 12px captions, 11px
 * micro text and 10px group labels. Arabic keeps every size and drops the
 * letter spacing and capitals, which would break its joined letters. The
 * ladder lives in styles/tokens.css and styles/typography.css.
 */

type Step = { size: number; weight?: number; line?: number };
const LADDER: Record<string, Step> = {
  'bt-text': { size: 14, weight: 400, line: 20 },
  'bt-description': { size: 13, weight: 400, line: 18.2 },
  'bt-card-title': { size: 15, weight: 750 },
  'bt-heading': { size: 16, weight: 800 },
  'bt-caption': { size: 12, weight: 500 },
  'bt-micro': { size: 11, line: 16 },
  'bt-label': { size: 10, weight: 600 },
};

async function measure(page: Page, names: string[]) {
  return page.evaluate(list => {
    const host = document.querySelector('main') ?? document.body;
    return Object.fromEntries(list.map(name => {
      const node = document.createElement('p');
      node.className = name;
      node.textContent = 'Reference 1234';
      host.append(node);
      const style = getComputedStyle(node);
      const reading = {
        size: parseFloat(style.fontSize), weight: Number(style.fontWeight), line: parseFloat(style.lineHeight),
        tracking: style.letterSpacing, transform: style.textTransform,
      };
      node.remove();
      return [name, reading];
    }));
  }, names);
}

for (const locale of ['en', 'ar'] as const) for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`${locale} ${width}px: every text role reads its step of the ladder`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/${locale}/watches`);
    await page.evaluate(() => document.fonts.ready);
    const readings = await measure(page, [...Object.keys(LADDER), 'bt-page-title']);
    for (const [name, step] of Object.entries(LADDER)) {
      const reading = readings[name];
      expect(reading.size, name).toBeCloseTo(step.size, 1);
      if (step.weight !== undefined) expect(reading.weight, name).toBe(step.weight);
      if (step.line !== undefined) expect(reading.line, name).toBeCloseTo(step.line, 1);
    }
    expect(readings['bt-page-title'].size).toBe(width === 390 ? 20 : 24);
    expect(readings['bt-page-title'].weight).toBe(800);
    for (const name of ['bt-card-title', 'bt-heading', 'bt-page-title', 'bt-label']) {
      if (locale === 'ar') expect(['0px', 'normal'], name).toContain(readings[name].tracking);
      else expect(['0px', 'normal'], name).not.toContain(readings[name].tracking);
    }
    expect(readings['bt-label'].transform).toBe(locale === 'ar' ? 'none' : 'uppercase');
  });
}

test('no section or card heading on Watches, the page a guest lands on, is drawn larger than the page title', async ({ page }) => {
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/en/watches');
    await expect(page.locator('main h1')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const sizes = await page.evaluate(() => {
      const size = (node: Element) => parseFloat(getComputedStyle(node).fontSize);
      const title = document.querySelector('main h1');
      return { title: title ? size(title) : 0, others: Array.from(document.querySelectorAll('main h2, main h3, main h4'), size) };
    });
    expect(sizes.title, `${width}px page title`).toBeGreaterThan(0);
    for (const other of sizes.others) expect(other, `${width}px`).toBeLessThan(sizes.title);
  }
});
