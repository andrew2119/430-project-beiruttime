import { afterEach, expect, it, vi } from 'vitest';
import { Dependency } from '../gateway/dependency';
const { dependencies } = vi.hoisted(() => ({ dependencies: new Map() }));
vi.mock('@/registry-loader', () => ({
  gatewayRegistrations: [
    { service: 'identity', path: '/v1/accounts/login', methods: ['POST'], roles: ['public'] },
    { service: 'catalog', path: '/v1/discovery/watches', methods: ['GET'], roles: ['public'] },
  ],
}));
vi.mock('@/lib/bff/status', () => ({
  dependencies, serviceNames: ['identity', 'catalog'], requestId: () => 'test-request',
  privateHeaders: (id: string) => ({ 'Cache-Control': 'no-store', 'X-Request-ID': id }),
}));
import { forward } from '../gateway/forward';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); dependencies.clear(); });

/** The caller address the service was sent, for one browser request. */
async function sent(headers: Record<string, string>, service: 'identity' | 'catalog' = 'identity') {
  let named: string | null = null;
  vi.stubGlobal('fetch', vi.fn(async (_url: URL, init: RequestInit) => {
    named = new Headers(init.headers).get('X-BT-Caller-Address');
    return Response.json({});
  }));
  dependencies.set(service, new Dependency(service, `https://${service}.test`));
  const path = service === 'identity' ? ['v1', 'accounts', 'login'] : ['v1', 'discovery', 'watches'];
  const response = await forward(new Request(`http://localhost:3000/api/web/v1/${service}/${path.join('/')}`, {
    method: service === 'identity' ? 'POST' : 'GET', headers: { Origin: 'http://localhost:3000', ...headers },
  }), { params: Promise.resolve({ service, path }) });
  expect(response.status).toBe(200);
  return named;
}

it('names each caller to Identity from the address the edge sets', async () => {
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', 'sample-environment');
  expect(await sent({ 'X-Real-IP': '203.0.113.7' })).toBe('203.0.113.7');
  expect(await sent({ 'X-Real-IP': '2001:db8::8' })).toBe('2001:db8::8');
});

it('drops a caller address supplied from outside', async () => {
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', 'sample-environment');
  expect(await sent({ 'X-BT-Caller-Address': '198.51.100.9' })).toBeNull();
  expect(await sent({ 'X-BT-Caller-Address': '198.51.100.9', 'X-Real-IP': '203.0.113.7' })).toBe('203.0.113.7');
});

it('names no caller where no trusted edge sets the address', async () => {
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', '');
  expect(await sent({ 'X-Real-IP': '203.0.113.7', 'X-BT-Caller-Address': '198.51.100.9' })).toBeNull();
});

it('names no caller for a value that is not one address, or to another service', async () => {
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', 'sample-environment');
  expect(await sent({ 'X-Real-IP': '203.0.113.7, 198.51.100.9' })).toBeNull();
  expect(await sent({ 'X-Real-IP': '203.0.113.7' }, 'catalog')).toBeNull();
});
