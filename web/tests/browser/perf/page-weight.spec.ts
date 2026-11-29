import { expect, test, type Request } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { openAtRest } from '../visual/at-rest';

/**
 * Page weight against web/perf-budgets.json: for each route and locale, the
 * image bytes the page pulls, the largest single image, the images it fetched
 * while they were wholly off screen, and the page's own data requests.
 * First-load JavaScript is checked by scripts/check-page-size.mjs, not here.
 */
type Ceiling = { open: string; imageBytes: number; imageBytesEach: number; offscreenImages: number; dataRequests: number };
type Budgets = { pageWeight: { locales: string[]; routes: Record<string, Ceiling> } };

const { pageWeight } = JSON.parse(readFileSync(path.resolve(__dirname, '../../../perf-budgets.json'), 'utf8')) as Budgets;

/** The bytes the server sent for a response, from its declared length when it
 *  has one and otherwise from the body the browser received. */
async function sentBytes(request: Request) {
  const response = await request.response();
  if (!response) return 0;
  const declared = Number(response.headers()['content-length']);
  if (Number.isSafeInteger(declared) && declared >= 0) return declared;
  return (await response.body().catch(() => Buffer.alloc(0))).byteLength;
}

/** A page prefetch or a build file is the framework's, not a data read. */
const dataRequest = (request: Request) => {
  if (!['fetch', 'xhr'].includes(request.resourceType())) return false;
  const url = new URL(request.url());
  return !url.pathname.startsWith('/_next/') && !url.searchParams.has('_rsc') && request.headers()['rsc'] !== '1';
};

test.describe('page weight', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', "the bytes a page pulls are the server's, so one engine reads them");

  for (const [route, ceiling] of Object.entries(pageWeight.routes)) {
    for (const locale of pageWeight.locales) {
      test(`${route} in ${locale} stays inside its ceilings`, async ({ page }) => {
        const images: Request[] = [];
        const reads: string[] = [];
        page.on('request', (request) => {
          if (request.resourceType() === 'image') images.push(request);
          else if (dataRequest(request)) reads.push(request.url());
        });
        await openAtRest(page, `/${locale}${ceiling.open}`);
        await page.waitForLoadState('networkidle');

        const sizes = await Promise.all(images.map(async (request) => ({ url: request.url(), bytes: await sentBytes(request) })));
        const requested = new Set(images.map((request) => request.url()));
        const offscreen = await page.evaluate(
          (urls) =>
            [...document.images].flatMap((image) => {
              const source = image.currentSrc || image.src;
              if (!source || !urls.includes(new URL(source, location.href).href)) return [];
              // An image inside the main tray is on screen only where the tray shows it.
              const box = image.getBoundingClientRect();
              const frame = image.closest('#main-content')?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
              const top = Math.max(0, frame.top), bottom = Math.min(innerHeight, frame.bottom);
              const left = Math.max(0, frame.left), right = Math.min(innerWidth, frame.right);
              const off = box.bottom <= top || box.top >= bottom || box.right <= left || box.left >= right;
              return off ? [source] : [];
            }),
          [...requested],
        );
        const total = sizes.reduce((sum, { bytes }) => sum + bytes, 0);
        await test.info().attach('page weight', { body: JSON.stringify({ route, locale, total, sizes, offscreen, reads }, null, 2), contentType: 'application/json' });

        expect(total, 'image bytes').toBeLessThanOrEqual(ceiling.imageBytes);
        expect(sizes.filter(({ bytes }) => bytes > ceiling.imageBytesEach), 'images over the single-image ceiling').toEqual([]);
        expect(offscreen.length, `offscreen images: ${offscreen.join(', ')}`).toBeLessThanOrEqual(ceiling.offscreenImages);
        expect(reads.length, `data requests: ${reads.join(', ')}`).toBeLessThanOrEqual(ceiling.dataRequests);
      });
    }
  }
});
