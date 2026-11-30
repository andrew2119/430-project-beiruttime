import { expect, test } from '@playwright/test';
import { chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import { forcedLeftToRight, openForReading, READING_ROUTES, readingText } from '../helpers/reading-text';

/**
 * FE-06: an Arabic page reads in one digit style and one currency form, names
 * known places in Arabic, keeps a number set apart in the page's own direction,
 * and keeps the direction of whatever a person types.
 * Runs at 1440x900 and 390x844 through the desktop and phone projects, in both themes.
 */
const LATIN_PLACES = /\b(Beirut|Tripoli|Sidon|Saida|Tyre|Jounieh|Byblos|Jbeil|Zahle|Zahleh|Baalbek|Batroun|Nabatieh|Aley|Broummana|Antelias|Dbayeh|Baabda)\b/;

for (const { locale, theme } of PREFERENCES.filter((preference) => preference.locale === 'ar')) {
  for (const { route } of READING_ROUTES) {
    test(`${route || '/'} reads in one digit style, one currency form and Arabic place names (${theme})`, async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, theme);
      await openForReading(page, localePath(locale, route));
      const text = await readingText(page);
      expect(text.filter((run) => /[0-9۰-۹]/.test(run)), 'Arabic digits only, outside references and typed values').toEqual([]);
      expect(text.filter((run) => /[0-9٠-٩]\s*(US)?\$|\$\s*[0-9٠-٩]|[0-9٠-٩]\s*دولار/.test(run)), 'amounts carry the USD code, never a symbol or a word').toEqual([]);
      expect(text.filter((run) => LATIN_PLACES.test(run.replace(/Beirut Time/g, ''))), 'known places are named in Arabic').toEqual([]);
      expect((await forcedLeftToRight(page)).filter((run) => /[0-9٠-٩]/.test(run)), 'a number set apart keeps the page direction and its digits; only a reference shown as written reads left to right').toEqual([]);
    });
  }
}

for (const { locale, theme } of PREFERENCES) {
  test(`typed text keeps its own direction in ${locale} (${theme})`, async ({ page, context, baseURL }) => {
    await chooseTheme(context, baseURL!, theme);
    // The gallery keeps loading placeholders on show for good, so this waits for its scripts instead.
    await page.goto(localePath(locale, '/internal/components'), { waitUntil: 'networkidle' });
    const fields = page.locator('#main-content').locator('input.bt-input:is([type="text"],[type="search"],[type="email"],[type="tel"],[type="url"],[type="password"]), textarea.bt-textarea');
    expect(await fields.count()).toBeGreaterThan(0);
    expect(await fields.evaluateAll((nodes) => nodes.filter((node) => node.getAttribute('dir') !== 'auto').map((node) => node.outerHTML.slice(0, 120))), 'every typed field follows its own text').toEqual([]);
    const other = locale === 'ar' ? { text: 'Hand-wound movement, serviced 2025', dir: 'ltr' } : { text: 'ساعة يدوية التعبئة', dir: 'rtl' };
    for (const field of [page.locator('#main-content input.bt-input[type="text"]:not([readonly]):not([disabled])').first(), page.locator('#main-content textarea.bt-textarea:not([readonly]):not([disabled])').first()]) {
      await field.fill(other.text);
      await expect(field).toHaveValue(other.text);
      expect(await field.evaluate((node, dir) => node.matches(`:dir(${dir})`), other.dir), `${other.text} reads ${other.dir}`).toBe(true);
    }
  });
}

test('an empty field on an Arabic page starts on the right, then follows what is typed', async ({ page }) => {
  await page.goto(localePath('ar', '/help'), { waitUntil: 'networkidle' });
  const search = page.locator('#help-search');
  // A search box also reads its own text line by line, which would start an empty one on the left.
  const reading = () => search.evaluate((node) => { const style = getComputedStyle(node); return `${style.direction} ${style.unicodeBidi}`; });
  await expect.poll(reading).toBe('rtl isolate');
  await search.fill('Omega');
  await expect.poll(reading).toBe('ltr plaintext');
  await search.fill('');
  await expect.poll(reading).toBe('rtl isolate');
});
