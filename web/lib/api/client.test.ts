import { afterEach, expect, it, vi } from 'vitest';
import { request, requestValidated } from './client';

afterEach(() => vi.unstubAllGlobals());

const page = (name: string) => ({ items: [{ id: name }] });

it('asks whether a kept list changed and reuses it on a 304', async () => {
  const fetch = vi.fn(async (_path: string, init: RequestInit) => new Headers(init.headers).get('If-None-Match') === '"v1"'
    ? new Response(null, { status: 304 })
    : Response.json(page('first'), { headers: { ETag: '"v1"' } }));
  vi.stubGlobal('fetch', fetch);
  expect(await requestValidated('/api/web/v1/catalog/v1/discovery/watches?a=1')).toEqual(page('first'));
  expect(await requestValidated('/api/web/v1/catalog/v1/discovery/watches?a=1')).toEqual(page('first'));
  expect(new Headers(fetch.mock.calls[0][1].headers).get('If-None-Match')).toBeNull();
  expect(new Headers(fetch.mock.calls[1][1].headers).get('If-None-Match')).toBe('"v1"');
});

it('shows the new list when the server says it changed', async () => {
  let version = 1;
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(page(`v${version}`), { headers: { ETag: `"v${version}"` } })));
  expect(await requestValidated('/api/web/v1/catalog/v1/discovery/watches?a=2')).toEqual(page('v1'));
  version = 2;
  expect(await requestValidated('/api/web/v1/catalog/v1/discovery/watches?a=2')).toEqual(page('v2'));
});

it('forgets a kept list once the server stops validating it', async () => {
  const fetch = vi.fn(async () => Response.json(page('plain')));
  vi.stubGlobal('fetch', fetch);
  await requestValidated('/api/web/v1/catalog/v1/discovery/watches?a=3');
  await requestValidated('/api/web/v1/catalog/v1/discovery/watches?a=3');
  expect(new Headers(fetch.mock.calls[1][1].headers).get('If-None-Match')).toBeNull();
});

it('never sends a validator on an ordinary read', async () => {
  const fetch = vi.fn(async (_path: string, _init: RequestInit) => Response.json(page('x'), { headers: { ETag: '"v1"' } }));
  vi.stubGlobal('fetch', fetch);
  await request('/api/web/v1/catalog/v1/discovery/watches?a=4');
  await request('/api/web/v1/catalog/v1/discovery/watches?a=4');
  expect(new Headers(fetch.mock.calls[1][1].headers).get('If-None-Match')).toBeNull();
});
