import { test, expect, type Page } from '@playwright/test';
import { TRAY } from '../helpers/header-fold';

/**
 * Census F63: every page at 390 wide, and again at 360 for the narrowest common phones,
 * in both languages, as a visitor meets it.
 * A page fails when it scrolls sideways, draws something past the screen edge,
 * cuts off text without an ellipsis, shows a control under the 44px tap size,
 * or shows its heading cut off or under the heading's buttons.
 * Sideways rows are printed for reading. The last cases check that a shrunk heading
 * gives its folded line's room back, and that the site installs and answers offline.
 */
const PAGES = ['/watches', '/about', '/account', '/account/security', '/auction-policy', '/brand-quotes', '/business', '/business-intake', '/business/contacts', '/business/customizations',
  '/business/job-changes', '/business/membership', '/business/payout-account', '/business/review-history', '/business/work', '/buyer', '/buying', '/cancellations', '/care/cleaning', '/care/fit', '/care/reduction',
  '/checkout', '/consent', '/custom-requests', '/customize', '/help', '/image-credits', '/inbox', '/offers', '/operations/auction-exceptions', '/operations/audit',
  '/operations/dashboard', '/operations/inspections', '/operations/moderation', '/operations/verification', '/prices', '/questions', '/repair-quotes', '/sell', '/seller/auctions', '/seller/dashboard',
  '/seller/lifecycle', '/seller/listings', '/seller/payout-recipient', '/seller/verification', '/seller/withdrawals', '/services', '/settings'];

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

function measure() {
  const width = document.documentElement.clientWidth;
  const name = (e: Element) => `${e.tagName.toLowerCase()}.${[...e.classList].slice(0, 2).join('.')} "${(e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 28)}"`;
  const shown = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
  const held = (e: Element) => {
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      const r = p.getBoundingClientRect();
      if (getComputedStyle(p).overflowX !== 'visible' && r.left >= -1 && r.right <= width + 1) return true;
    }
    return false;
  };
  const past: string[] = [], rows: string[] = [], cut: string[] = [], small: string[] = [], wide: string[] = [];
  /** Names what makes a page-sized box scroll sideways, hidden boxes included. */
  const blame = (box: Element) => {
    const edge = box.getBoundingClientRect(), left = Math.max(edge.left, 0), right = Math.min(edge.right, width);
    wide.push(`${name(box)} scrolls ${box.scrollWidth}>${box.clientWidth}`);
    for (const e of box.querySelectorAll('*')) {
      const r = e.getBoundingClientRect();
      if (r.width > 0 && (r.right > right + 0.5 || r.left < left - 0.5)) wide.push(`${name(e)} ${Math.round(r.left)}..${Math.round(r.right)} ${getComputedStyle(e).position}`);
    }
  };
  let sideways = document.documentElement.scrollWidth > window.innerWidth + 1;
  if (sideways) blame(document.documentElement);
  for (const e of document.body.querySelectorAll('*')) {
    if (!shown(e)) continue;
    const r = e.getBoundingClientRect(), s = getComputedStyle(e), h = e as HTMLElement;
    if ((r.right > width + 1 || r.left < -1) && !held(e)) past.push(`${name(e)} ${Math.round(r.left)}..${Math.round(r.right)}`);
    const wider = h.scrollWidth > h.clientWidth + 1 && h.clientWidth > 0;
    if (wider && /auto|scroll/.test(s.overflowX)) {
      if (/auto|scroll/.test(s.overflowY) && h.clientHeight > 600) { sideways = true; blame(e); }
      else rows.push(`${name(e)} ${h.scrollWidth}>${h.clientWidth}`);
    }
    const text = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim());
    if (text && /hidden|clip/.test(s.overflow) && (wider ? s.textOverflow !== 'ellipsis' : h.scrollHeight > h.clientHeight + 2 && h.clientHeight > 0)) cut.push(`${name(e)} ${h.scrollWidth}x${h.scrollHeight} in ${h.clientWidth}x${h.clientHeight}`);
    if (e.matches('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=tab]') && r.height < 43.5 && !(e.tagName === 'A' && s.display === 'inline') && !e.closest('label')) small.push(`${name(e)} h${Math.round(r.height)}`);
  }
  const first = (list: string[]) => [...new Set(list)].slice(0, 8);
  const headings: string[] = [];
  for (const h of document.querySelectorAll<HTMLElement>('h1')) {
    if (!shown(h)) continue;
    if (h.scrollWidth > h.clientWidth + 1) headings.push(`${name(h)} is cut ${h.scrollWidth}>${h.clientWidth}`);
    const own = getComputedStyle(h);
    // A detail title clamps to two lines on purpose; any other clipped heading is a fault.
    if (h.scrollHeight > h.clientHeight + 2 && /hidden|clip/.test(own.overflowY) && own.webkitLineClamp === 'none') headings.push(`${name(h)} is cut ${h.scrollHeight}>${h.clientHeight} high`);
    const a = h.getBoundingClientRect();
    for (const k of h.closest('.hx-titlerow')?.querySelectorAll('.hx-actions > *') ?? []) {
      const b = k.getBoundingClientRect();
      if (b.width > 0 && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) headings.push(`${name(h)} is under ${name(k)}`);
    }
  }
  return { sideways, headings: first(headings), past: first(past), rows: first(rows), cut: first(cut), small: first(small), wide: first(wide) };
}

async function walk(page: Page, locale: string, path: string, width = 390) {
  await page.goto(`/${locale}${path}`);
  await expect.soft(page.locator('h1:visible').first(), 'the page shows its title').toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
  await page.waitForTimeout(600);
  await expect.soft(page.locator('[role="alert"] h1:visible'), 'the page did not fail').toHaveCount(0);
  const found = await page.evaluate(measure);
  console.log(`PHONE ${JSON.stringify({ locale, path, width, ...found })}`);
  await page.screenshot({ path: test.info().outputPath(`phone-${width}-${locale}-${path.slice(1).replaceAll('/', '-')}.png`) });
  expect.soft(found.sideways, 'the page does not scroll sideways').toBe(false);
  expect.soft(found.past, 'nothing is drawn past the screen edge').toEqual([]);
  expect.soft(found.headings, 'the heading is whole and clear of its buttons').toEqual([]);
  expect.soft(found.cut, 'no text is cut off without an ellipsis').toEqual([]);
  expect.soft(found.small, 'every control is at least 44px tall to tap').toEqual([]);
}

for (const locale of ['en', 'ar'] as const) {
  for (const path of PAGES) test(`${locale} ${path} fits a phone`, async ({ page }) => { await walk(page, locale, path); });
  test(`${locale} the first watch fits a phone`, async ({ page }) => {
    await page.goto(`/${locale}/watches`);
    const watch = page.locator(`a[href^="/${locale}/watches/"]:visible`).first();
    if (!await watch.waitFor({ timeout: 10_000 }).then(() => true, () => false)) test.skip(true, 'no published watch on this stack');
    await walk(page, locale, (await watch.getAttribute('href'))!.slice(locale.length + 1));
  });
}

test.describe('the narrowest phones', () => {
  test.use({ viewport: { width: 360, height: 780 } });
  for (const locale of ['en', 'ar'] as const) {
    for (const path of PAGES) test(`${locale} ${path} fits a 360 wide phone`, async ({ page }) => { await walk(page, locale, path, 360); });
  }
});

for (const locale of ['en', 'ar'] as const) test(`${locale} a shrunk heading keeps no room for its folded line`, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/${locale}/help`);
  const header = page.locator(`${TRAY} [data-sx-root="B"][data-sx-ready]`);
  await expect(header).toHaveCount(1);
  const line = header.locator('.hx-count[data-sx-fold]');
  await expect(line).toHaveCount(1);
  await expect.poll(() => line.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThan(0);
  // Room to scroll past the whole fold, however little the page itself holds.
  await header.evaluate(node => {
    const room = document.createElement('div');
    room.style.blockSize = '2000px';
    node.parentElement!.append(room);
  });
  await page.locator(TRAY).evaluate(node => node.scrollTo({ top: node.scrollHeight, behavior: 'instant' }));
  await expect(header).toHaveAttribute('data-sx-c');
  await expect.poll(() => line.evaluate(node => node.getBoundingClientRect().height)).toBe(0);
});

test.describe('installed', () => {
  test.use({ serviceWorkers: 'allow' });
  for (const locale of ['en', 'ar'] as const) test(`${locale} installs with its icons and answers offline`, async ({ page, context }) => {
    await page.goto(`/${locale}/watches`);
    // The manifest the page itself links, as the browser would find it.
    const linked = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(linked, 'the page links its manifest').toBeTruthy();
    const manifest = await (await page.request.get(linked!)).json();
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe(`/${locale}`);
    expect((manifest.icons as { sizes: string }[]).map(icon => icon.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    for (const icon of manifest.icons as { src: string; sizes: string }[]) {
      const body = await (await page.request.get(icon.src)).body();
      expect(`${body.readUInt32BE(16)}x${body.readUInt32BE(20)}`, icon.src).toBe(icon.sizes);
    }
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    // Cut the network where the worker reads it: browser offline emulation alone does not reach a service worker.
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await worker.evaluate(() => { globalThis.fetch = () => Promise.reject(new TypeError('offline')); });
    await context.setOffline(true);
    await page.goto(`/${locale}/help`);
    // The offline page speaks the language of the address it stands in for.
    await expect(page).toHaveTitle(locale === 'ar' ? 'أنت غير متصل · بيروت تايم' : "You're offline · Beirut Time");
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    await page.screenshot({ path: test.info().outputPath(`phone-${locale}-offline.png`) });
  });
});
