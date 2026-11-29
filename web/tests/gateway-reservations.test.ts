import { beforeEach, expect, it, vi } from 'vitest';
const { identity, orders } = vi.hoisted(() => ({ identity: vi.fn(), orders: vi.fn() }));
vi.mock('@/lib/bff/status', () => ({
  dependencies: new Map([['identity', { request: identity }], ['orders', { request: orders }]]),
  serviceNames: ['identity', 'orders'], requestId: () => 'reservation-proof',
  privateHeaders: (id: string) => ({ 'Cache-Control': 'no-store', 'X-Request-ID': id }),
}));
import { forward } from '../gateway/forward';

const body = JSON.stringify({ watch_id: 'watch', quote_id: 'quote', expected_revision: 1 });
function reserve(path: string) {
  const request = new Request('http://localhost:3000/api/web/v1/orders' + path, { method: 'POST', body, headers: {
    Authorization: 'Bearer synthetic-buyer', Origin: 'http://localhost:3000', 'Content-Type': 'application/json', 'Idempotency-Key': 'reservation-proof' } });
  return forward(request, { params: Promise.resolve({ service: 'orders', path: path.split('/').slice(1) }) });
}
beforeEach(() => {
  identity.mockReset(); orders.mockReset();
  identity.mockResolvedValue(Response.json({ actor: { subject_id: 'synthetic-buyer' }, roles: ['buyer'] }));
  orders.mockResolvedValue(Response.json({ status: 'succeeded', payment_authority: false }));
});

it('no longer opens the old reservation route to buyers', async () => {
  const response = await reserve('/v1/reservations');
  expect(response.status).toBe(404);
  expect((await response.json()).error.code).toBe('not_found');
  expect(orders).not.toHaveBeenCalled();
});

it('still forwards a buyer to the exact reservation route', async () => {
  const response = await reserve('/v1/exact-reservations');
  expect(response.status).toBe(200);
  expect(orders).toHaveBeenCalledOnce();
  expect(orders.mock.calls[0].slice(0, 2)).toEqual(['POST', '/v1/exact-reservations']);
});
