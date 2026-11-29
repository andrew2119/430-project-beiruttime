import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dependency } from './dependency';
const { dependencies } = vi.hoisted(() => ({ dependencies: new Map() }));
vi.mock('@/registry-loader', () => ({
  gatewayRegistrations: [
    { service: 'communications', path: '/v1/buyer-workspace', methods: ['GET'], roles: ['buyer'] },
    { service: 'communications', path: '/v1/inbox', methods: ['GET'], roles: ['buyer'] },
    { service: 'orders', path: '/v1/orders/:id/payment-attempts', methods: ['POST'], roles: ['buyer'] },
  ],
}));
vi.mock('@/lib/bff/status', () => ({
  dependencies, serviceNames: ['communications', 'orders', 'identity'], requestId: () => 'test-request',
  privateHeaders: (id: string) => ({ 'Cache-Control': 'no-store', 'X-Request-ID': id }),
}));
import { forward } from './forward';

const orderId = '00000000-0000-4000-8000-000000000001';
const envelope = (code: string) => JSON.stringify({ error: { code, message: 'The payment could not be started.', request_id: 'test-request', details: { not_applied: true } } });
const json = { 'Content-Type': 'application/json' };
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  dependencies.set('identity', { request: async () => Response.json({ actor: { subject_id: 'test-buyer' }, roles: ['buyer'] }) });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  dependencies.clear();
});

function call(service: string, route: string, method = 'GET') {
  const headers = new Headers({ Origin: 'http://localhost:3000', Authorization: 'Bearer test-session' });
  if (method === 'POST') headers.set('Content-Type', 'application/json');
  return forward(new Request(`http://localhost:3000/api/web/v1/${service}${route}`, { method, headers, body: method === 'POST' ? '{}' : undefined }),
    { params: Promise.resolve({ service, path: route.slice(1).split('/') }) });
}

it('keeps the inbox open while buyer workspace keeps failing', async () => {
  const upstream = vi.fn(async (url: URL) => url.pathname === '/v1/buyer-workspace'
    ? new Response('<html>failure</html>', { status: 503, headers: { 'Content-Type': 'text/html' } })
    : Response.json({ items: [] }));
  vi.stubGlobal('fetch', upstream);
  dependencies.set('communications', new Dependency('communications', 'https://communications.test'));
  for (let count = 0; count < 4; count++) expect((await call('communications', '/v1/buyer-workspace')).status).toBe(503);
  expect(upstream).toHaveBeenCalledTimes(3);
  const inbox = await call('communications', '/v1/inbox');
  expect(inbox.status).toBe(200);
  expect(await inbox.json()).toEqual({ items: [] });
  expect(upstream).toHaveBeenCalledTimes(4);
});

it('never opens the circuit on a service\'s own well-formed 503 answer', async () => {
  const body = envelope('service_auth_unavailable');
  const upstream = vi.fn(async (url: URL) => url.pathname === '/v1/buyer-workspace'
    ? new Response(body, { status: 503, headers: json }) : Response.json({ items: [] }));
  vi.stubGlobal('fetch', upstream);
  const dependency = new Dependency('communications', 'https://communications.test');
  dependencies.set('communications', dependency);
  for (let count = 0; count < 10; count++) {
    const response = await call('communications', '/v1/buyer-workspace');
    expect(response.status).toBe(503);
    expect(await response.text()).toBe(body);
  }
  expect(dependency.circuit('/v1/buyer-workspace')).toMatchObject({ failures: 0, openedAt: 0 });
  expect((await call('communications', '/v1/inbox')).status).toBe(200);
  expect(upstream).toHaveBeenCalledTimes(11);
});

it.each([
  ['a refused payment', 409, 'recovery_assignment_unavailable'],
  ['a payment tried again too soon', 429, 'try_later'],
  ['a payment that cannot start', 503, 'recovery_assignment_unavailable'],
  ['an unexpected failure', 500, 'internal_error'],
])('passes %s on to the page unchanged and logs its code', async (_label, status, code) => {
  const body = envelope(code);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status, headers: json })));
  dependencies.set('orders', new Dependency('orders', 'https://orders.test'));
  const response = await call('orders', `/v1/orders/${orderId}/payment-attempts`, 'POST');
  expect(response.status).toBe(status);
  expect(response.headers.get('Content-Type')).toBe('application/json');
  expect(await response.text()).toBe(body);
  if (status < 500) expect(warn).not.toHaveBeenCalled();
  else {
    expect(warn).toHaveBeenCalledOnce();
    const line = JSON.parse(String(warn.mock.calls[0][0]));
    expect(line).toEqual({ level: 'WARNING', event: 'upstream.error', service: 'orders', method: 'POST',
      route: '/v1/orders/:id/payment-attempts', status, code, request_id: 'test-request' });
  }
});

it('never opens the circuit on a service\'s own well-formed 429 answer', async () => {
  const body = envelope('try_later');
  const upstream = vi.fn(async () => new Response(body, { status: 429, headers: json }));
  vi.stubGlobal('fetch', upstream);
  const dependency = new Dependency('orders', 'https://orders.test');
  dependencies.set('orders', dependency);
  for (let count = 0; count < 4; count++) {
    const response = await call('orders', `/v1/orders/${orderId}/payment-attempts`, 'POST');
    expect(response.status).toBe(429);
    expect(await response.text()).toBe(body);
  }
  expect(dependency.circuit('/v1/orders/:id/payment-attempts')).toMatchObject({ failures: 0, openedAt: 0 });
  expect(upstream).toHaveBeenCalledTimes(4);
});

it('still counts an unexpected failure toward the circuit of its own route only', async () => {
  const upstream = vi.fn(async (url: URL) => url.pathname === '/v1/buyer-workspace'
    ? new Response(envelope('internal_error'), { status: 500, headers: json }) : Response.json({ items: [] }));
  vi.stubGlobal('fetch', upstream);
  const dependency = new Dependency('communications', 'https://communications.test');
  dependencies.set('communications', dependency);
  for (let count = 0; count < 3; count++) expect((await call('communications', '/v1/buyer-workspace')).status).toBe(500);
  expect(dependency.circuit('/v1/buyer-workspace').openedAt).toBeGreaterThan(0);
  const refused = await call('communications', '/v1/buyer-workspace');
  expect(refused.status).toBe(503);
  expect((await refused.json()).error.code).toBe('unavailable');
  expect((await call('communications', '/v1/inbox')).status).toBe(200);
  expect(upstream).toHaveBeenCalledTimes(4);
});

it('logs an upstream failure without a readable error code and never its message', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('private failure text', { status: 502, headers: { 'Content-Type': 'text/plain' } })));
  dependencies.set('communications', new Dependency('communications', 'https://communications.test'));
  const response = await call('communications', '/v1/inbox');
  expect(response.status).toBe(503);
  expect((await response.json()).error.code).toBe('unavailable');
  expect(warn).toHaveBeenCalledOnce();
  expect(JSON.parse(String(warn.mock.calls[0][0]))).toMatchObject({ service: 'communications', route: '/v1/inbox', status: 502, code: null, request_id: 'test-request' });
  expect(String(warn.mock.calls[0][0])).not.toContain('private failure text');
});
