import { afterEach, expect, it, vi } from 'vitest';
import { Dependency } from './dependency';
const { dependencies } = vi.hoisted(() => ({ dependencies: new Map() }));
vi.mock('@/registry-loader', () => ({
  gatewayRegistrations: [{ service: 'catalog', path: '/v1/discovery/watches', methods: ['GET'], roles: ['public'] },
    { service: 'catalog', path: '/v1/uploads', methods: ['POST'], roles: ['public'] }],
}));
vi.mock('@/lib/bff/status', () => ({
  dependencies, serviceNames: ['catalog'], requestId: () => 'test-request',
  privateHeaders: (id: string) => ({ 'Cache-Control': 'no-store', 'X-Request-ID': id }),
}));
import { forward } from './forward';

afterEach(() => { vi.unstubAllGlobals(); dependencies.clear(); });

function list(headers: Record<string, string> = {}) {
  return forward(new Request('http://localhost:3000/api/web/v1/catalog/v1/discovery/watches?sort=newest', { headers }),
    { params: Promise.resolve({ service: 'catalog', path: ['v1', 'discovery', 'watches'] }) });
}

it('passes a list validator back to the browser', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [] }, { headers: { ETag: '"list-7"' } })));
  dependencies.set('catalog', new Dependency('catalog', 'https://catalog.test'));
  const response = await list();
  expect(response.status).toBe(200);
  expect(response.headers.get('ETag')).toBe('"list-7"');
});

it('asks the service whether the list changed and answers 304 when it did not', async () => {
  const upstream = vi.fn(async (_url: URL, init: RequestInit) => new Headers(init.headers).get('If-None-Match') === '"list-7"'
    ? new Response(null, { status: 304, headers: { ETag: '"list-7"' } })
    : Response.json({ items: [] }, { headers: { ETag: '"list-7"' } }));
  vi.stubGlobal('fetch', upstream);
  dependencies.set('catalog', new Dependency('catalog', 'https://catalog.test'));
  const response = await list({ 'If-None-Match': '"list-7"' });
  expect(response.status).toBe(304);
  expect(await response.text()).toBe('');
  expect(response.headers.get('ETag')).toBe('"list-7"');
});

it('drops a malformed validator instead of passing it on', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [] }, { headers: { ETag: 'list 7, "x"' } })));
  dependencies.set('catalog', new Dependency('catalog', 'https://catalog.test'));
  expect((await list()).headers.get('ETag')).toBeNull();
});

it('passes the checksum of an uploaded file on to the service', async () => {
  const upstream = vi.fn(async (_url: URL, init: RequestInit) => Response.json({ checksum: new Headers(init.headers).get('X-Content-SHA256') }));
  vi.stubGlobal('fetch', upstream);
  dependencies.set('catalog', new Dependency('catalog', 'https://catalog.test'));
  const checksum = 'a'.repeat(64);
  const response = await forward(new Request('http://localhost:3000/api/web/v1/catalog/v1/uploads', {
    method: 'POST', body: 'file', headers: { Origin: 'http://localhost:3000', 'Content-Type': 'image/png', 'X-Content-SHA256': checksum },
  }), { params: Promise.resolve({ service: 'catalog', path: ['v1', 'uploads'] }) });
  expect(await response.json()).toEqual({ checksum });
});
