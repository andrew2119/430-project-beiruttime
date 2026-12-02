import { expect, it } from 'vitest';
import { routeBudget } from '@/gateway/route-budgets';

// The service lets each peer call take 2.5 s (see request-assignments dependencies), so the gateway
// must wait longer than the service can.
it('keeps the staff assignments budget above what the service allows its peers', () => {
  const pooledRead = 5000, local = 1200, peer = 2500;
  expect(routeBudget('service-operations', 'GET', '/v1/customization-assignments/test-record'))
    .toBeGreaterThanOrEqual(4 * peer + pooledRead + local);
  expect(routeBudget('service-operations', 'POST', '/v1/customization-assignments/test-record'))
    .toBeGreaterThanOrEqual(5 * peer + 2 * pooledRead + (2000 + 8 * 3000) + 2 * (2000 + 3 * 3000) + local);
});
