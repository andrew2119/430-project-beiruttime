import { expect, test, type Route } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * A change of language keeps what a person has typed or picked. The check in
 * tests/locale-retention.browser.tsx switches the language from the header
 * control and from the settings page, and after each switch the same password
 * field still holds its value, the same file field still holds its file, the
 * unsent filter and the pending submission's reference are unchanged, and the
 * address keeps its query and fragment.
 *
 * The check runs in the browser, on a host page this spec serves at the app's
 * own address: the check and everything it mounts are bundled here, the router
 * is a fixture that records each refresh and refuses navigation, and the
 * session read answers as a guest. Every request is answered here, so nothing
 * reaches the app or its services, and nothing is submitted.
 */
const WEB = path.resolve(__dirname, '../..');
const HOST_PATH = '/en/locale-retention-host';
const BUNDLE_PATH = '/locale-retention-host.js';
const SESSION_READ = '/api/web/v1/identity/v1/accounts/refresh';

/** The part of esbuild's interface the host uses. */
type Build = {
  onResolve(options: { filter: RegExp }, resolve: (args: { path: string }) => { path: string; namespace: string }): void;
  onLoad(options: { filter: RegExp; namespace: string }, load: (args: { path: string }) => { contents: string; loader: 'js'; resolveDir: string }): void;
};
type Bundler = { build(options: Record<string, unknown> & { plugins: { name: string; setup(build: Build): void }[] }): Promise<{ outputFiles: { text: string }[] }> };

/** esbuild as the installed test runner carries it, so the host needs no build step of its own. */
function esbuild(): Bundler {
  const fromWeb = createRequire(path.join(WEB, 'package.json'));
  const vite = createRequire(fromWeb.resolve('vitest/package.json')).resolve('vite/package.json');
  return createRequire(vite)('esbuild');
}

/** The route hooks the check's providers read, as a fixture: a refresh is counted, a navigation is refused. */
const NAVIGATION_FIXTURE = `
const refuse = (name) => () => { throw new Error('the locale check never navigates (' + name + ')'); };
const router = {
  refresh() { window.__btRouterRefreshes = (window.__btRouterRefreshes || 0) + 1; },
  prefetch() {},
  push: refuse('push'), replace: refuse('replace'), back: refuse('back'), forward: refuse('forward'),
};
export function useRouter() { return router; }
export function usePathname() { return window.location.pathname; }
export function useSearchParams() { return new URLSearchParams(window.location.search); }
`;

/** A link as a plain anchor; the check follows no link. */
const LINK_FIXTURE = `
import { createElement } from 'react';
export default function Link({ href, prefetch, replace, scroll, shallow, ...props }) {
  return createElement('a', { ...props, href: typeof href === 'string' ? href : String(href?.pathname ?? '') });
}
`;

const ENTRY = `
import { checkLocaleRetention } from './tests/locale-retention.browser';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.__btCheckLocaleRetention = () => checkLocaleRetention(document.getElementById('host'));
`;

async function bundle() {
  const fixtures: Record<string, string> = { 'next/navigation': NAVIGATION_FIXTURE, 'next/link': LINK_FIXTURE };
  const result = await esbuild().build({
    stdin: { contents: ENTRY, resolveDir: WEB, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    alias: { '@': WEB, '@contracts': path.join(WEB, '../packages') },
    define: { 'process.env.NODE_ENV': '"development"' },
    logLevel: 'silent',
    plugins: [
      {
        name: 'route-fixtures',
        setup(build) {
          build.onResolve({ filter: /^next\/(navigation|link)$/ }, ({ path: name }) => ({ path: name, namespace: 'route-fixture' }));
          build.onLoad({ filter: /.*/, namespace: 'route-fixture' }, ({ path: name }) => ({ contents: fixtures[name], loader: 'js', resolveDir: WEB }));
        },
      },
    ],
  });
  return result.outputFiles[0].text;
}

test('a change of language keeps every unsent value, the chosen file and the address', async ({ page, baseURL }) => {
  const script = await bundle();
  const origin = new URL(baseURL!).origin;
  const unexpected: string[] = [];
  const answer = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && url.pathname === HOST_PATH && request.method() === 'GET') {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><title>Locale retention</title></head><body><div id="host"></div><script src="${BUNDLE_PATH}"></script></body></html>`,
      });
    }
    if (url.origin === origin && url.pathname === BUNDLE_PATH) return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
    // The session read answers as a guest, so the settings page shows its signed-out state.
    if (url.origin === origin && url.pathname === SESSION_READ && request.method() === 'POST') {
      return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthorized', request_id: 'locale-retention-host', details: {} } }) });
    }
    unexpected.push(`${request.method()} ${request.url()}`);
    return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not served by the locale retention host' });
  };
  await page.context().route('**/*', answer);

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const response = await page.goto(`${origin}${HOST_PATH}?filter=draft#pending`);
  expect(response?.status()).toBe(200);
  await page.waitForFunction(() => typeof (window as unknown as { __btCheckLocaleRetention?: unknown }).__btCheckLocaleRetention === 'function');

  // The check throws, naming what was lost, if any value, file, reference or address part changes.
  await page.evaluate(() => (window as unknown as { __btCheckLocaleRetention: () => Promise<void> }).__btCheckLocaleRetention());

  await test.info().attach('router-refreshes', {
    body: String(await page.evaluate(() => (window as unknown as { __btRouterRefreshes?: number }).__btRouterRefreshes ?? 0)),
    contentType: 'text/plain',
  });
  expect(new URL(page.url()).pathname, 'the language is back to English after the last reset').toBe(HOST_PATH);
  expect(new URL(page.url()).search + new URL(page.url()).hash).toBe('?filter=draft#pending');
  expect(unexpected, 'the check asked for nothing beyond the host page and the session read').toEqual([]);
  expect(errors, 'the host page raised no error').toEqual([]);
});
