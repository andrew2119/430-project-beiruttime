import { expect, test } from '@playwright/test';

/**
 * Every page answer carries the site's security headers (next.config.ts), and every
 * page the front door serves carries its content policy (proxy.ts): scripts only from
 * the site itself with the answer's own nonce, no plug-ins, no foreign form targets,
 * and no framing by any other site.
 */

const REQUIRED: [string, string][] = [
  ['x-content-type-options', 'nosniff'],
  ['x-frame-options', 'DENY'],
  ['referrer-policy', 'strict-origin-when-cross-origin'],
  ['permissions-policy', 'camera=(), microphone=(), geolocation=()'],
];
const POLICY = [
  /script-src 'self' 'nonce-[A-Za-z0-9+/=_-]+' 'strict-dynamic'/,
  /object-src 'none'/,
  /base-uri 'self'/,
  /form-action 'self'/,
  /frame-ancestors 'none'/,
];

for (const path of ['/en', '/en/watches', '/ar/settings', '/en/help']) {
  test(`${path} carries the security headers and the content policy`, { tag: '@request-only' }, async ({ request }) => {
    const answer = await request.get(path);
    expect(answer.ok()).toBe(true);
    const headers = answer.headers();
    for (const [name, value] of REQUIRED) expect(headers[name], `${path}: ${name}`).toBe(value);
    for (const part of POLICY) expect(headers['content-security-policy'], `${path}: the content policy`).toMatch(part);
  });
}

test('two answers never share a script nonce', { tag: '@request-only' }, async ({ request }) => {
  const nonce = async () => (await request.get('/en')).headers()['content-security-policy']?.match(/'nonce-([^']+)'/)?.[1];
  const [first, second] = [await nonce(), await nonce()];
  expect(first).toBeTruthy();
  expect(first).not.toBe(second);
});

test('the service worker is always fetched fresh', { tag: '@request-only' }, async ({ request }) => {
  const answer = await request.get('/sw.js');
  expect(answer.headers()['cache-control']).toBe('no-cache');
  expect(answer.headers()['x-content-type-options']).toBe('nosniff');
});
