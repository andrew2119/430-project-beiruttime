import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const showMore = async locale => JSON.parse(await readFile(new URL(
  `../../../../web/features/pricing/${locale}.json`, import.meta.url), 'utf8')).showMore;

/** Picks a watch in the open picker on /prices, reading further result pages until it is listed.
 * Each look is its own short browser command, under one deadline for the whole search. */
export async function pickWatch(page, id) {
  const selector = `input[name="quote-watch"][value="${id}"]`;
  const names = [await showMore('en'), await showMore('ar')];
  const end = Date.now() + 20_000;
  while (!await page.evaluate(({ selector, names }) => {
    if (document.querySelector(selector)) return true;
    const more = [...document.querySelectorAll('button')].find(item => names.includes(item.textContent.trim()));
    if (more && !more.disabled && more.getAttribute('aria-busy') !== 'true') more.click();
    return false;
  }, { selector, names })) {
    assert.ok(Date.now() < end, 'the watch is listed in the picker');
    await new Promise(done => setTimeout(done, 50));
  }
  await page.click(selector);
}
