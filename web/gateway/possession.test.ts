import { afterEach, expect, it, vi } from 'vitest';
import { forward } from './forward';
import identityRegistration from '@/registrations/L02';
import listingEditor from '@/registrations/L03';

const { dependencies, roles, forwarded } = vi.hoisted(() => ({
  dependencies: new Map(), roles: { current: [] as string[] }, forwarded: [] as { service: string; method: string; path: string }[],
}));
vi.mock('@/registry-loader', () => ({ get gatewayRegistrations() { return [...identityRegistration.gateway, ...listingEditor.gateway]; } }));
vi.mock('@/lib/bff/status', () => ({
  dependencies, serviceNames: ['catalog', 'identity'], requestId: () => 'test-request',
  privateHeaders: () => ({ 'Cache-Control': 'no-store' }),
}));

function upstream(service: string) {
  return {
    request: async (method: string, path: string) => {
      if (service === 'identity' && path === '/internal/v1/principal') return Response.json({ actor: { subject_id: 'test-subject' }, roles: roles.current });
      forwarded.push({ service, method, path });
      return Response.json({ served: path });
    },
  };
}

function call(service: string, path: string) {
  const [route, query = ''] = path.split('?');
  const parts = route.split('/').filter(Boolean);
  return forward(new Request(`http://localhost:3000/api/web/v1/${service}/${route.replace(/^\//, '')}${query ? `?${query}` : ''}`, {
    headers: { Origin: 'http://localhost:3000', Authorization: 'Bearer test-session' },
  }), { params: Promise.resolve({ service, path: parts }) });
}

afterEach(() => { dependencies.clear(); forwarded.length = 0; });

function serve(...current: string[]) {
  roles.current = current;
  dependencies.set('identity', upstream('identity'));
  dependencies.set('catalog', upstream('catalog'));
}

it('the seller reads their listing possession step through the gateway', async () => {
  serve('private_seller');
  const response = await call('identity', '/v1/listing-reviews/test-listing');
  expect(response.status).toBe(200);
  expect(forwarded).toEqual([{ service: 'identity', method: 'GET', path: '/v1/listing-reviews/test-listing' }]);
});

it('the operator opens a listing possession review through the gateway', async () => {
  serve('operator');
  for (const [service, path] of [
    ['identity', '/v1/listing-reviews?page=1&page_size=25'],
    ['catalog', '/v1/operator/possession-listings?ids=test-listing'],
    ['identity', '/v1/listing-reviews/test-listing/review'],
  ]) expect((await call(service, path)).status, path).toBe(200);
  expect(forwarded).toEqual([
    { service: 'identity', method: 'GET', path: '/v1/listing-reviews?page=1&page_size=25' },
    { service: 'catalog', method: 'GET', path: '/v1/operator/possession-listings?ids=test-listing' },
    { service: 'identity', method: 'GET', path: '/v1/listing-reviews/test-listing/review' },
  ]);
});

it('keeps the operator possession desk closed to sellers', async () => {
  serve('private_seller', 'dealer');
  for (const [service, path] of [
    ['identity', '/v1/listing-reviews?page=1&page_size=25'],
    ['catalog', '/v1/operator/possession-listings?ids=test-listing'],
    ['identity', '/v1/listing-reviews/test-listing/review'],
  ]) expect((await call(service, path)).status, path).toBe(403);
  expect(forwarded).toEqual([]);
});
