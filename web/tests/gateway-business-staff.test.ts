import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const { identity, state } = vi.hoisted(() => ({ identity: vi.fn(), state: { roles: ['dealer'] as string[] } }));
vi.mock('@/lib/bff/status', () => ({
  dependencies: new Map([['identity', { request: identity }]]),
  serviceNames: ['identity'], requestId: () => 'business-staff-proof',
  privateHeaders: (id: string) => ({ 'Cache-Control': 'no-store', 'X-Request-ID': id }),
}));
import { forward } from '../gateway/forward';

const origin = 'https://beirut.test';
const business = '00000000-0000-4000-8000-000000000001';
const operation = '00000000-0000-4000-8000-000000000002';
// The staff paths the business pages call, sent through the real registered gateway entries.
const staffCalls = [
  ['GET', '/v2/businesses/mine'],
  ['GET', `/v2/business-staff/workspaces/${business}`],
  ['POST', `/v2/business-staff/workspaces/${business}/people`],
  ['POST', '/v2/business-staff/commands'],
  ['GET', `/v2/business-operations/${operation}`],
] as const;

function send(method: string, path: string) {
  const headers = new Headers({ Authorization: 'Bearer synthetic-proof', Origin: origin, 'Content-Type': 'application/json' });
  const request = new Request(`${origin}/api/web/v1/identity${path}`, { method, headers, body: method === 'POST' ? '{}' : undefined });
  return forward(request, { params: Promise.resolve({ service: 'identity', path: path.split('/').slice(1) }) });
}
function forwarded() {
  return identity.mock.calls.filter(([, path]) => path !== '/internal/v1/principal').map(([method, path]) => `${method} ${path}`);
}

beforeEach(() => {
  vi.stubEnv('BT_PUBLIC_WEB_ORIGINS', origin);
  state.roles = ['dealer'];
  identity.mockReset();
  identity.mockImplementation(async (method: string, path: string) => path === '/internal/v1/principal'
    ? Response.json({ actor: { subject_id: 'synthetic-owner' }, roles: state.roles })
    : Response.json({ served: `${method} ${path}` }));
});
afterEach(() => vi.unstubAllEnvs());

it.each(staffCalls)('forwards an owner %s %s to the identity service', async (method, path) => {
  const response = await send(method, path);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ served: `${method} ${path}` });
  expect(forwarded()).toEqual([`${method} ${path}`]);
});

it('lets a signed-in person without a business read their empty business list', async () => {
  state.roles = ['buyer'];
  expect((await send('GET', '/v2/businesses/mine')).status).toBe(200);
});

it.each(staffCalls.slice(1))('refuses %s %s to a signed-in person without a business role', async (method, path) => {
  state.roles = ['buyer'];
  const response = await send(method, path);
  expect(response.status).toBe(403);
  expect(forwarded()).toEqual([]);
});

it('passes the identity refusal of a colleague who is not an owner back unchanged', async () => {
  identity.mockImplementation(async (_method: string, path: string) => path === '/internal/v1/principal'
    ? Response.json({ actor: { subject_id: 'synthetic-colleague' }, roles: ['dealer'] })
    : Response.json({ error: { code: 'forbidden', message: 'Only a current owner of this business can manage its colleagues.' } }, { status: 403 }));
  const response = await send('POST', '/v2/business-staff/commands');
  expect(response.status).toBe(403);
  expect((await response.json()).error.message).toBe('Only a current owner of this business can manage its colleagues.');
  expect(forwarded()).toEqual(['POST /v2/business-staff/commands']);
});
