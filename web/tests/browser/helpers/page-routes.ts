import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';

/**
 * Every page the app serves, read from web/app itself, so a page added later
 * joins every walk that uses this list without anyone naming it.
 *
 * A route keeps its dynamic segments, such as /watches/[id]. openRoute fills
 * them from the first matching link on the parent page, as a person would
 * reach them, and otherwise opens the route with an id nothing holds, so its
 * not-found or empty state is what gets checked. The bare address is judged
 * where it lands.
 */
const APP = resolve(__dirname, '../../../app');

function walk(directory: string, segments: string[]): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) {
      if (entry.name === 'api' && segments.length === 0) return [];
      // A (group) folder organises files and adds nothing to the address.
      const next = /^\(.+\)$/.test(entry.name) ? segments : [...segments, entry.name];
      return walk(join(directory, entry.name), next);
    }
    return /^page\.[jt]sx?$/.test(entry.name) ? [`/${segments.join('/')}`] : [];
  });
}

/** Every page route, sorted, with each dynamic segment still in brackets. */
export const PAGE_ROUTES: readonly string[] = [...new Set(walk(APP, []))].sort();

const DYNAMIC = /\[[^\]]+\]/g;

/** Opens a route in one language; a dynamic route follows a real link when its parent page offers one. */
export async function openRoute(page: Page, locale: string, route: string) {
  if (route === '/') {
    // The bare address has no page of its own: it hands a visitor on to their landing page,
    // sometimes only once the page has loaded, so the page judged is the one it lands on.
    // A streamed answer leaves twice, by the page's own redirect and by the server's one-second
    // refresh counted from load. When the page's move comes late, as the refresh starts, Safari's
    // engine drops the refresh's load and fails any wait tracking it ("Frame load interrupted").
    // So nothing here tracks one move's load: it reads the address the frame has landed on,
    // then waits for that page's own load.
    await page.goto(`/${locale}`, { waitUntil: 'commit' });
    await expect.poll(() => new URL(page.url()).pathname.replace(/\/$/, ''), { timeout: 15_000 }).not.toBe(`/${locale}`);
    return page.waitForLoadState('load');
  }
  if (!route.includes('[')) return page.goto(`/${locale}${route}`);
  const parent = route.slice(0, route.indexOf('/[')) || '/';
  const escaped = route.split(DYNAMIC).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const shape = new RegExp(`^/${locale}${escaped.join('[^/?#]+')}$`);
  await page.goto(`/${locale}${parent === '/' ? '' : parent}`);
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
  const links = await page.locator('a[href]').evaluateAll(anchors => anchors.map(anchor => anchor.getAttribute('href') ?? ''));
  const found = links.find(href => shape.test(href.split(/[?#]/)[0]));
  return page.goto(found ?? `/${locale}${route.replace(DYNAMIC, '0')}`);
}
